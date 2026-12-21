import { windowApprovals } from "@host/workspace/turns/windowApprovals.ts";
import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { runBoundedGitMutation } from "@host/tools/git/boundedMutation.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import type { ConfirmBoundedGitMutation } from "@host/workspace/projects/projectTools.ts";
import { readGitDiff, readGitStatus } from "@host/tools/git/worktree.ts";
import type { GitBoundedMutation } from "@shared/git/gitBoundedMutation.ts";

const runDir = realpathSync.native(tmpdir());
// These scenarios run several complete Git operations on real Windows repositories.
const mutationScenarioTimeout = 90_000;
const created: string[] = [];
afterEach(() => {
  for (const directory of created.splice(0)) {
    const target = realpathSync.native(directory);
    if (dirname(target) !== runDir || !basename(target).startsWith("git-mutation-fixture-"))
      throw new Error("Unexpected Git test fixture directory");
    rmSync(target, { recursive: true, force: true });
  }
});
function git(root: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", args, {
    cwd: root,
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  });
}
const seed = repositorySeed((root) => {
  git(root, "init", "--template=", "-q", "-b", "main");
  git(root, "config", "user.name", "Fixture");
  git(root, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(root, "test.txt"), "original\n");
  writeFileSync(join(root, "other.txt"), "original\n");
  git(root, "add", "--", "test.txt", "other.txt");
  git(root, "commit", "-qm", "fixture only");
});

function fixture() {
  // Each test uses a fresh repository in the runner-provided temporary directory.
  const directory = mkdtempSync(join(runDir, "git-mutation-fixture-"));
  created.push(directory);
  const root = join(realpathSync.native(directory), "repo");
  seed(root);
  return root;
}

const commit: GitBoundedMutation = {
  kind: "commit",
  branch: "main",
  paths: ["test.txt"],
  message: "fixture change",
};
const worktree: GitBoundedMutation = { kind: "worktree", branch: "main", name: "review" };
const assertOwner = () => {};

test.skipIf(process.platform !== "win32")(
  "settings creates the confirmed prefixed sibling and preserves a destination occupied during consent",
  async () => {
    const root = fixture();
    const store = createThreadStore(join(dirname(root), "store"));
    store.select(root);
    const confirm = vi.fn<ConfirmBoundedGitMutation>();
    const host = createConcurrentWindowWorkspace(
      async () => [],
      { onEvent() {} },
      undefined,
      store,
      undefined,
      undefined,
      undefined,
      confirm,
    );
    const base = { ref: "refs/heads/main", oid: git(root, "rev-parse", "HEAD").trim() };
    const request = { workspacePath: root, base, directoryPrefix: "release" };
    try {
      await expect(
        host.createManagedWorktree({ ...request, directoryPrefix: "../escape" }),
      ).rejects.toThrow();
      expect(confirm).not.toHaveBeenCalled();
      let target = "";
      function confirmedPath(details: string) {
        const [tip, path] = details.split("\n");
        expect(tip).toBe(`main @ ${base.oid}`);
        expect(dirname(path)).toBe(dirname(root));
        expect(basename(path)).toMatch(/^repo-worktree-release-[0-9a-f-]{12}$/);
        return path;
      }
      confirm.mockImplementationOnce(async (_owner, _title, details) => {
        target = confirmedPath(details);
        mkdirSync(target);
        writeFileSync(join(target, "keep.txt"), "occupied");
        return true;
      });
      await expect(host.createManagedWorktree(request)).rejects.toThrow("Git 状态已更改");
      expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("occupied");
      expect(store.registeredPaths()).toEqual([root]);
      confirm.mockImplementationOnce(async (_owner, _title, details) => {
        target = confirmedPath(details);
        return true;
      });
      const createdTree = await host.createManagedWorktree(request);
      expect(createdTree?.path).toBe(target);
      expect(git(target, "rev-parse", "HEAD").trim()).toBe(base.oid);
      expect(store.registeredPaths()).toContain(target);
    } finally {
      await host.close();
    }
  },
  mutationScenarioTimeout,
);
async function stageAction(root: string): Promise<GitBoundedMutation> {
  const diff = await readGitDiff(root, { group: "unstaged", path: "test.txt" });
  return { kind: "stage", path: "test.txt", preview: diff.text };
}

test(
  "consented mutations stage only the selected file, commit only the index and check out pinned HEAD",
  async () => {
    const root = fixture();
    writeFileSync(join(root, "test.txt"), "selected edit\n");
    writeFileSync(join(root, "other.txt"), "not selected\n");
    const confirm = vi.fn(async () => true);
    expect(
      await runBoundedGitMutation(root, await stageAction(root), assertOwner, confirm),
    ).toEqual({
      outcome: "staged",
    });
    expect(git(root, "diff", "--cached", "--name-only").trim()).toBe("test.txt");
    writeFileSync(join(root, "test.txt"), "unstaged followup\n");
    expect(await runBoundedGitMutation(root, commit, assertOwner, confirm)).toEqual({
      outcome: "committed",
    });
    expect(git(root, "show", "HEAD:test.txt")).toBe("selected edit\n");
    expect(git(root, "show", "HEAD:other.txt")).toBe("original\n");
    const path = `${root}-worktree-review`;
    expect(await runBoundedGitMutation(root, worktree, assertOwner, confirm)).toEqual({
      outcome: "worktree-created",
      path,
    });
    expect(readFileSync(join(path, "test.txt"), "utf8")).toBe("selected edit\n");
    expect(readFileSync(join(root, "test.txt"), "utf8")).toBe("unstaged followup\n");
    expect(git(path, "rev-parse", "HEAD")).toBe(git(root, "rev-parse", "HEAD"));
    expect(git(path, "branch", "--show-current")).toBe("");
    expect(confirm).toHaveBeenCalledTimes(3);
  },
  mutationScenarioTimeout,
);

test(
  "denial, changed preview, changed index and occupied destination do not apply the requested write",
  async () => {
    const root = fixture();
    const path = join(root, "test.txt");
    writeFileSync(path, "first edit\n");
    const stage = await stageAction(root);
    expect(await runBoundedGitMutation(root, stage, assertOwner, async () => false)).toEqual({
      outcome: "cancelled",
    });
    await expect(
      runBoundedGitMutation(root, stage, assertOwner, async () => {
        writeFileSync(path, "changed while prompting\n");
        return true;
      }),
    ).rejects.toThrow("Git 状态已更改");
    expect(git(root, "diff", "--cached", "--name-only")).toBe("");
    git(root, "add", "--", "test.txt");
    const head = git(root, "rev-parse", "HEAD");
    await expect(
      runBoundedGitMutation(root, commit, assertOwner, async () => {
        writeFileSync(path, "different staged blob\n");
        git(root, "add", "--", "test.txt");
        return true;
      }),
    ).rejects.toThrow("Git 状态已更改");
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    const dest = `${root}-worktree-review`;
    await expect(
      runBoundedGitMutation(root, worktree, assertOwner, async () => {
        mkdirSync(dest);
        writeFileSync(join(dest, "keep.txt"), "do not overwrite");
        return true;
      }),
    ).rejects.toThrow("Git 状态已更改");
    expect(readFileSync(join(dest, "keep.txt"), "utf8")).toBe("do not overwrite");
  },
  mutationScenarioTimeout,
);

test("bulk stage confirms only eligible tracked text and publishes a single index", async () => {
  const root = fixture();
  writeFileSync(join(root, "binary.bin"), Buffer.from([0, 1, 2]));
  git(root, "add", "--", "binary.bin");
  git(root, "commit", "-qm", "binary fixture");
  writeFileSync(join(root, "binary.bin"), Buffer.from([0, 3, 4, 5]));
  writeFileSync(join(root, "untracked.txt"), "leave alone");
  writeFileSync(join(root, "test.txt"), "first edit\n");
  writeFileSync(join(root, "other.txt"), "second edit\n");
  const action = { kind: "stage-tracked" } as const;
  await expect(
    runBoundedGitMutation(root, action, assertOwner, async () => {
      writeFileSync(join(root, "other.txt"), "stale edit\n");
      return true;
    }),
  ).rejects.toThrow("Git 状态已更改");
  expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  const confirm = vi.fn(async () => true);
  await expect(runBoundedGitMutation(root, action, assertOwner, confirm)).resolves.toEqual({
    outcome: "staged-tracked",
    count: 2,
  });
  expect(confirm).toHaveBeenCalledExactlyOnceWith("暂存 2 个文本文件", "main\nother.txt\ntest.txt");
  expect(git(root, "diff", "--cached", "--name-only").trim().split(/\r?\n/)).toEqual([
    "other.txt",
    "test.txt",
  ]);
  expect(git(root, "diff", "--name-only").trim()).toBe("binary.bin");
  expect(readFileSync(join(root, "binary.bin"))).toEqual(Buffer.from([0, 3, 4, 5]));
  expect(readFileSync(join(root, "untracked.txt"), "utf8")).toBe("leave alone");
}, 60_000);

test("restore preserves the staged version and leaves other files untouched", async () => {
  const root = fixture();
  const path = join(root, "test.txt");
  writeFileSync(path, "staged edit\n");
  git(root, "add", "--", "test.txt");
  writeFileSync(path, "unstaged edit\n");
  writeFileSync(join(root, "other.txt"), "other edit\n");
  const { text: preview } = await readGitDiff(root, { group: "unstaged", path: "test.txt" });
  const action = { kind: "restore", path: "test.txt", preview } as const;
  const index = readFileSync(join(root, ".git", "index"));
  const head = git(root, "rev-parse", "HEAD");
  await expect(
    runBoundedGitMutation(root, action, assertOwner, async () => false),
  ).resolves.toEqual({ outcome: "cancelled" });
  expect(readFileSync(path, "utf8")).toBe("unstaged edit\n");
  const confirm = vi.fn(async () => true);
  await expect(runBoundedGitMutation(root, action, assertOwner, confirm)).resolves.toEqual({
    outcome: "restored",
  });
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    "还原未暂存的编辑？",
    expect.stringContaining("main\ntest.txt"),
  );
  expect(readFileSync(path, "utf8")).toBe("staged edit\n");
  expect(readFileSync(join(root, "other.txt"), "utf8")).toBe("other edit\n");
  expect(readFileSync(join(root, ".git", "index"))).toEqual(index);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
}, 30_000);

test.each(["content", "HEAD", "index"])(
  "restore rejects stale %s after confirmation",
  async (changed) => {
    const root = fixture();
    const path = join(root, "test.txt");
    writeFileSync(path, "unstaged edit\n");
    const { text: preview } = await readGitDiff(root, { group: "unstaged", path: "test.txt" });
    const action = { kind: "restore", path: "test.txt", preview } as const;
    await expect(
      runBoundedGitMutation(root, action, assertOwner, async () => {
        switch (changed) {
          case "content":
            writeFileSync(path, "new edit\n");
            break;
          case "HEAD":
            git(root, "commit", "--allow-empty", "-qm", "advance HEAD");
            break;
          case "index":
            writeFileSync(join(root, "other.txt"), "staged other edit\n");
            git(root, "add", "--", "other.txt");
            break;
        }
        return true;
      }),
    ).rejects.toThrow("Git 状态已更改");
    expect(readFileSync(path, "utf8")).toBe(
      changed === "content" ? "new edit\n" : "unstaged edit\n",
    );
  },
  30_000,
);

test("status exposes the configured push destination and pinned HEAD only on a branch", async () => {
  const root = fixture();
  const bare = join(dirname(root), "fixture destination.git");
  git(root, "init", "--bare", bare);
  git(root, "remote", "add", "review", bare);
  expect((await readGitStatus(root)).pushUpstream).toBeUndefined();
  git(root, "config", "branch.main.remote", "review");
  git(root, "config", "branch.main.merge", "refs/heads/review/main");
  const oid = git(root, "rev-parse", "HEAD").trim();
  const upstream = (await readGitStatus(root)).pushUpstream;
  expect(upstream).toEqual({ remote: "review", ref: "refs/heads/review/main", oid });
  expect(
    realpathSync.native(git(root, "remote", "get-url", "--push", "--all", "review").trim()),
  ).toBe(bare);

  git(root, "switch", "--detach");
  expect((await readGitStatus(root)).pushUpstream).toBeUndefined();
}, 30_000);

test.skipIf(process.platform !== "win32")(
  "approves and commits the complete multi-line message and staged path list",
  async () => {
    const root = fixture();
    const paths = Array.from({ length: 16 }, (_, i) => `example-${i}-${"x".repeat(60)}.txt`);
    for (const name of paths) writeFileSync(join(root, name), name);
    git(root, "add", "--", ...paths);
    const message = "feat: update examples\n\n" + "details ".repeat(20).trim();
    let details = "";
    const { confirmBoundedGitMutation } = windowApprovals(
      async (request) => {
        details = request.details;
        return "once";
      },
      () => {},
      new AbortController().signal,
    );
    await expect(
      runBoundedGitMutation(
        root,
        { kind: "commit", branch: "main", paths, message },
        assertOwner,
        (title, body) => confirmBoundedGitMutation(root, title, body, new AbortController().signal),
      ),
    ).resolves.toEqual({ outcome: "committed" });
    expect(details).toContain(message);
    for (const path of paths) expect(details).toContain(path);
    expect(git(root, "log", "-1", "--format=%B").trim()).toBe(message);
  },
  mutationScenarioTimeout,
);
