import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { readGitStatus, readGitDiff } from "@host/tools/git/worktree";
import type { ThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { cmd, repo, temp } from "./readFixture";

test("discovers and opens only registered Git worktree peers after checking the live metadata", async () => {
  const main = realpathSync.native(repo());
  const other = realpathSync.native(repo());
  const parent = realpathSync.native(temp());
  const linked = join(parent, "linked");
  const stale = join(parent, "stale");
  const unregistered = join(parent, "unregistered");
  const copied = join(parent, "copied");
  writeFileSync(join(main, "tracked"), "base\n");
  cmd(main, "add", "tracked");
  cmd(main, "commit", "-qm", "base");
  for (const path of [linked, stale, unregistered])
    cmd(main, "worktree", "add", "-q", "--detach", path, "HEAD");
  mkdirSync(copied);
  writeFileSync(join(copied, ".git"), readFileSync(join(linked, ".git")));

  const paths = [main, linked, stale, copied, other];
  const routes: string[] = [];
  const store = {
    lastWorkspace: () => main,
    savedProjectSettings: () => undefined,
    projectCatalog: () => ({ registeredCount: paths.length, paths }),
    projectThreads(path: string) {
      if (!paths.includes(path)) throw new Error("Unknown project");
      return { activeThreadId: null, threads: [] };
    },
    commitRoute(path: string) {
      routes.push(path);
    },
  } as unknown as ThreadStore;
  const workspace = createWindowWorkspace(async () => [], { onEvent: () => {} }, undefined, store);
  try {
    const listed = await workspace.getRegisteredGitWorktrees({ workspacePath: main });
    expect(listed.map(({ path }) => path)).toEqual([linked, stale]);
    expect(routes).toEqual([]);
    await expect(
      workspace.openRegisteredGitWorktree({ workspacePath: other, worktreePath: linked }),
    ).rejects.toThrow(/项目已切换/);
    await expect(
      workspace.openRegisteredGitWorktree({ workspacePath: main, worktreePath: unregistered }),
    ).rejects.toThrow(/尚未登记/);

    cmd(main, "worktree", "remove", stale);
    mkdirSync(stale); // A registered directory still exists, but it is no longer a Git worktree.
    for (const worktreePath of [copied, other, stale]) {
      await expect(
        workspace.openRegisteredGitWorktree({ workspacePath: main, worktreePath }),
      ).rejects.toThrow(/无法验证/);
    }
    expect(routes).toEqual([]);
    expect(workspace.getWorkspace()?.path).toBe(main);

    await expect(
      workspace.openRegisteredGitWorktree({ workspacePath: main, worktreePath: linked }),
    ).resolves.toMatchObject({ path: linked });
    expect(routes).toEqual([linked]);
    expect(workspace.getWorkspace()?.path).toBe(linked);
    const fromLinked = await workspace.getRegisteredGitWorktrees({ workspacePath: linked });
    expect(fromLinked.map(({ path }) => path)).toEqual([main]);
  } finally {
    await workspace.close();
  }
}, 20_000);

test("limits discovery to the selected root; verifies linked-worktree backlink and isolates inherited Git environment", async () => {
  const main = repo(),
    dir = join(main, "child"),
    sibling = temp(),
    linked = join(sibling, "linked");
  mkdirSync(dir);
  writeFileSync(join(main, "tracked"), "initial");
  cmd(main, "add", "tracked");
  cmd(main, "commit", "-qm", "first");
  cmd(main, "worktree", "add", "-q", "-b", "second", linked);
  vi.stubEnv("GIT_DIR", join(main, ".git"));
  vi.stubEnv("GIT_WORK_TREE", main);
  vi.stubEnv("GIT_INDEX_FILE", join(main, "bad-index"));
  vi.stubEnv("GIT_CONFIG_COUNT", "1");
  vi.stubEnv("GIT_CONFIG_KEY_0", "core.worktree");
  vi.stubEnv("GIT_CONFIG_VALUE_0", dir);
  expect((await readGitStatus(dir)).isRepository).toBe(false);
  writeFileSync(join(linked, "tracked"), "linked only");
  expect(await readGitStatus(linked)).toMatchObject({
    branch: "second",
    entries: [{ path: "tracked", group: "unstaged", status: "M" }],
  });
  expect((await readGitDiff(linked, { path: "tracked", group: "unstaged" })).text).toContain(
    "linked only",
  );
  expect((await readGitStatus(main)).entries).toEqual([]);
  writeFileSync(join(dir, ".git"), readFileSync(join(linked, ".git")));
  await expect(readGitStatus(dir)).rejects.toThrow(/Unsupported/);
});
