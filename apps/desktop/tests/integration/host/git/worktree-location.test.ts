import { execFileSync } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { runBoundedGitMutation } from "@host/tools/git/boundedMutation.ts";
import { createWorktreeLocationStore } from "@host/tools/git/worktreeLocationStore.ts";
import { worktreeParentIdentity } from "@host/tools/git/worktreeParent.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";

let temp: string, repo: string, parent: string, storeDir: string;
const pick = vi.fn<() => Promise<string[]>>();
let store: ReturnType<typeof createWorktreeLocationStore>;
function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
}
beforeEach(async () => {
  temp = await mkdtemp(join(await realpath(tmpdir()), "worktree-location-"));
  repo = join(temp, "repo");
  parent = join(temp, "chosen");
  storeDir = join(temp, "user-data");
  await Promise.all([mkdir(repo), mkdir(parent), mkdir(storeDir)]);
  git(repo, "init", "-qb", "main");
  await writeFile(join(repo, "note"), "hello");
  git(repo, "add", "note");
  git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "initial",
  );
  pick.mockReset().mockResolvedValue([parent]);
  store = createWorktreeLocationStore(storeDir, pick);
});
afterEach(async () => {
  const canonical = await realpath(temp);
  if (
    dirname(canonical) !== (await realpath(tmpdir())) ||
    !basename(canonical).startsWith("worktree-location-")
  )
    throw new Error("Unexpected fixture");
  await rm(canonical, { recursive: true, force: true });
});
const owner = () => {};
function create(confirm: (title: string, details: string) => Promise<boolean>, name = "review") {
  return runBoundedGitMutation(
    repo,
    { kind: "worktree", name, branch: "main" },
    owner,
    confirm,
    undefined,
    store.resolveParent,
  );
}

test.skipIf(process.platform !== "win32")(
  "managed creation registers the exact picked destination in the window host",
  async () => {
    await store.choose({ mode: "custom", revision: "empty" });
    const threads = createThreadStore(join(storeDir, "threads"));
    threads.select(repo);
    let approved = "";
    const host = createConcurrentWindowWorkspace(
      async () => [],
      { onEvent() {} },
      undefined,
      threads,
      undefined,
      undefined,
      undefined,
      async (_source, _title, details) => {
        approved = details.split("\n")[1];
        return dirname(approved) === parent;
      },
      undefined,
      undefined,
      store.resolveParent,
    );
    try {
      const base = { ref: "refs/heads/main", oid: git(repo, "rev-parse", "HEAD") };
      const result = await host.createManagedWorktree({
        workspacePath: repo,
        base,
        directoryPrefix: "review",
      });
      expect(result?.path).toBe(approved);
      expect(dirname(approved)).toBe(parent);
      expect(threads.registeredPaths()).toContain(approved);
      expect(git(approved, "rev-parse", "HEAD")).toBe(base.oid);
      expect(await host.getRegisteredGitWorktrees({ workspacePath: repo })).toContainEqual(result);
    } finally {
      await host.close();
    }
  },
  60_000,
);

test("managed location persists across store instances and retries preserve the approved checkout", async () => {
  const saved = await store.choose({ mode: "managed", revision: "empty" });
  expect(saved.path).toBe(join(storeDir, "worktrees"));
  store = createWorktreeLocationStore(storeDir, pick);
  const destination = join(saved.path!, "repo-worktree-review");
  const confirm = vi.fn(async (_title: string, details: string) => {
    expect(details.split("\n")[1]).toBe(destination);
    return true;
  });
  await expect(create(confirm)).resolves.toEqual({
    outcome: "worktree-created",
    path: destination,
  });
  expect(git(destination, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "HEAD"));
  expect(git(destination, "branch", "--show-current")).toBe("");
  await writeFile(join(destination, "note"), "keep");
  await expect(create(confirm)).rejects.toThrow();
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(await readFile(join(destination, "note"), "utf8")).toBe("keep");
}, 60_000);

test("custom location uses native selection, ignores cancellation, and rejects stale approvals", async () => {
  const saved = await store.choose({ mode: "custom", revision: "empty" });
  expect(saved.path).toBe(parent);
  pick.mockResolvedValueOnce([]);
  expect(await store.choose({ mode: "custom", revision: saved.revision })).toEqual(saved);
  const confirm = vi.fn(async () => {
    await rename(parent, parent + "-old");
    await mkdir(parent);
    return true;
  });
  await expect(create(confirm)).rejects.toThrow("Git 状态已更改");
  expect(confirm).toHaveBeenCalledOnce();
  await expect(lstat(join(parent, "repo-worktree-review"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(create(confirm)).rejects.toThrow();
  expect(confirm).toHaveBeenCalledOnce();
  const repicked = await store.choose({ mode: "custom", revision: saved.revision });
  await expect(
    create(async () => {
      await store.choose({ mode: "sibling", revision: repicked.revision });
      return true;
    }),
  ).rejects.toThrow("Git 状态已更改");
  expect(await store.resolveParent()).toBeUndefined();
  expect(git(repo, "worktree", "list", "--porcelain").split("worktree ")).toHaveLength(2);
}, 60_000);

test("explicit parents reject nested Git and redirected directories, default siblings allow an enclosing repo", async () => {
  const nested = join(repo, "src");
  await mkdir(nested);
  for (const path of [repo, nested, join(repo, ".git", "objects")]) {
    pick.mockResolvedValueOnce([path]);
    await expect(store.choose({ mode: "custom", revision: "empty" })).rejects.toThrow();
  }
  const redirected = join(temp, "redirect");
  await symlink(parent, redirected, process.platform === "win32" ? "junction" : "dir");
  await mkdir(join(parent, "child"));
  await expect(worktreeParentIdentity(join(redirected, "child"))).rejects.toThrow();
  git(temp, "init", "-qb", "main");
  await expect(create(async () => true)).resolves.toEqual({
    outcome: "worktree-created",
    path: join(temp, "repo-worktree-review"),
  });
  expect(await store.read()).toEqual({ mode: "sibling", revision: "empty", path: null });
}, 60_000);
