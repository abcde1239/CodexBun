import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import type { ConfirmBoundedGitMutation } from "@host/workspace/projects/projectTools.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import {
  inspectWorktreeRetirement,
  retireWorktree,
  type WorktreeRetirementScope,
} from "@host/workspace/worktrees/worktreeRetirement.ts";

const parent = realpathSync.native(tmpdir());
const roots: string[] = [];
const hosts: ReturnType<typeof createConcurrentWindowWorkspace>[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()));
  for (const root of roots.splice(0)) {
    const resolved = realpathSync.native(root);
    if (dirname(resolved) !== parent || !basename(resolved).startsWith("worktree-retirement-"))
      throw new Error("Refusing to clean an unexpected test directory");
    rmSync(resolved, { recursive: true, force: true });
  }
});

function git(path: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync("git", ["-C", path, ...args], {
    env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
  }).trim();
}

const seed = repositorySeed((workspacePath) => {
  git(workspacePath, "init", "--template=", "-q", "-b", "main");
  writeFileSync(join(workspacePath, ".gitignore"), "ignored.txt\n");
  git(workspacePath, "add", ".gitignore");
  git(
    workspacePath,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "base",
  );
});

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(parent, "worktree-retirement-")));
  roots.push(root);
  const workspacePath = join(root, "repo");
  const worktreePath = join(root, "chat-a123456789ab");
  seed(workspacePath);
  git(workspacePath, "worktree", "add", "-q", "--detach", worktreePath, "HEAD");
  const scope: WorktreeRetirementScope = {
    registeredPaths: [workspacePath, worktreePath],
    currentWorkspacePaths: [workspacePath],
    activeWorkspacePaths: [],
  };
  const archiveProject = vi.fn((path: string) => {
    scope.registeredPaths = scope.registeredPaths.filter((entry) => entry !== path);
  });
  return { root, scope, workspacePath, worktreePath, readScope: () => scope, archiveProject };
}

function windowHost(
  store: ReturnType<typeof createThreadStore>,
  confirm: ConfirmBoundedGitMutation,
  pick: () => Promise<string[]> = async () => [],
) {
  const host = createConcurrentWindowWorkspace(
    pick,
    undefined,
    undefined,
    store,
    undefined,
    undefined,
    undefined,
    confirm,
  );
  hosts.push(host);
  return host;
}

test("the concurrent host archives durably and the folder picker restores the saved route", async () => {
  const { root, workspacePath, worktreePath } = fixture();
  const storeRoot = join(root, "store");
  const store = createThreadStore(storeRoot);
  store.select(worktreePath);
  const threadId = "01988d12-eeaa-712e-84d3-9b5a591ffc01";
  store.bind(worktreePath, threadId, "Saved chat");
  store.activate(worktreePath, null);
  store.commitRoute(worktreePath, null, threadId);
  store.select(workspacePath);
  const confirm = vi
    .fn<ConfirmBoundedGitMutation>()
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  const host = windowHost(store, confirm, async () => [worktreePath]);
  const request = { workspacePath, worktreePath };
  await expect(host.archiveManagedWorktree(request)).resolves.toBe(false);
  expect(store.savedPaths()).toContain(worktreePath);
  await expect(host.archiveManagedWorktree(request)).resolves.toBe(true);
  expect(confirm.mock.calls[1]?.[2]).toContain(worktreePath);
  const reopened = createThreadStore(storeRoot);
  expect(reopened.lastWorkspace()).toBe(workspacePath);
  expect(reopened.savedPaths()).toEqual([workspacePath]);
  expect(reopened.projectThreads(worktreePath)).toMatchObject({
    activeThreadId: threadId,
    threads: [{ id: threadId, title: "Saved chat" }],
  });
  const registryPath = join(storeRoot, "last-workspace.json");
  const archivedRegistry = readFileSync(registryPath, "utf8");
  await expect(host.openSavedProject({ workspacePath: worktreePath, threadId })).rejects.toThrow(
    "请通过文件夹选择器重新打开",
  );
  expect(() => reopened.commitRoute(worktreePath, threadId, threadId)).toThrow(
    "请通过文件夹选择器重新打开",
  );
  expect(readFileSync(registryPath, "utf8")).toBe(archivedRegistry);
  expect(host.getWorkspace()?.path).toBe(workspacePath);
  expect(
    reopened.editProjectThread(worktreePath, threadId, { kind: "rename", title: "Renamed chat" }),
  ).toMatchObject({
    activeThreadId: threadId,
    overrides: [{ id: threadId, title: "Renamed chat" }],
  });
  await expect(host.getRegisteredGitWorktrees({ workspacePath })).resolves.toEqual([]);
  await expect(host.archiveManagedWorktree(request)).rejects.toThrow("已归档");
  expect(confirm).toHaveBeenCalledTimes(2);
  // Simulate a startup hint committed by an older host after the project was archived.
  writeFileSync(
    registryPath,
    JSON.stringify({ ...JSON.parse(archivedRegistry), path: worktreePath }),
  );
  expect(reopened.lastWorkspace()).toBeNull();
  await expect(host.selectWorkspace({ threadId: null })).resolves.toMatchObject({
    path: worktreePath,
  });
  expect(reopened.lastWorkspace()).toBe(worktreePath);
  expect(reopened.savedPaths()).toContain(worktreePath);
  expect(reopened.projectThreads(worktreePath)).toMatchObject({
    activeThreadId: threadId,
    threads: [{ id: threadId, title: "Saved chat" }],
    overrides: [{ id: threadId, title: "Renamed chat" }],
  });
});

test("the concurrent host rejects a target opened in another window during confirmation", async () => {
  const { root, workspacePath, worktreePath } = fixture();
  const storeRoot = join(root, "store");
  const store = createThreadStore(storeRoot);
  store.select(workspacePath);
  store.registerCreatedWorktree(worktreePath);
  const other = windowHost(
    createThreadStore(storeRoot),
    async () => true,
    async () => [worktreePath],
  );
  const confirm = vi.fn<ConfirmBoundedGitMutation>(async () => {
    await other.selectWorkspace();
    // The persisted startup hint alone cannot establish whether a window still uses the tree.
    store.select(workspacePath);
    return true;
  });
  const host = windowHost(store, confirm);
  await expect(host.archiveManagedWorktree({ workspacePath, worktreePath })).rejects.toThrow(
    "工作树正在窗口中打开",
  );
  expect(other.getWorkspace()?.path).toBe(worktreePath);
  expect(store.savedPaths()).toContain(worktreePath);
  await expect(host.archiveManagedWorktree({ workspacePath, worktreePath })).rejects.toThrow(
    "工作树正在窗口中打开",
  );
  expect(confirm).toHaveBeenCalledTimes(1);
});

test("an externally created checkout with a managed-looking name can only be archived", async () => {
  const input = fixture();
  const { workspacePath, worktreePath } = input;
  expect(await inspectWorktreeRetirement(input)).toEqual({
    outcome: "archive-available",
    worktreePath,
    deletionBlocked: "unverified-provenance",
  });
  git(
    worktreePath,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "detached history",
  );
  const head = git(worktreePath, "rev-parse", "HEAD");
  for (const file of ["ignored.txt", "untracked.txt"])
    writeFileSync(join(worktreePath, file), file);
  git(workspacePath, "worktree", "lock", worktreePath);
  expect(await retireWorktree(input, async () => true)).toEqual({
    outcome: "archived",
    worktreePath,
  });
  expect(input.archiveProject).toHaveBeenCalledExactlyOnceWith(worktreePath);
  expect(git(worktreePath, "rev-parse", "HEAD")).toBe(head);
  expect(git(workspacePath, "worktree", "list", "--porcelain")).toContain("\nlocked");
  for (const file of ["ignored.txt", "untracked.txt"])
    expect(readFileSync(join(worktreePath, file), "utf8")).toBe(file);
});

test("declining the confirmation leaves catalog metadata alone", async () => {
  const input = fixture();
  expect(await retireWorktree(input, async () => false)).toEqual({ outcome: "cancelled" });
  expect(input.archiveProject).not.toHaveBeenCalled();
});

test.each(["current", "active-session", "unregistered"] as const)(
  "rechecks %s after confirmation",
  async (reason) => {
    const input = fixture();
    const result = await retireWorktree(input, async () => {
      if (reason === "current") input.scope.currentWorkspacePaths = [input.worktreePath];
      if (reason === "active-session") input.scope.activeWorkspacePaths = [input.worktreePath];
      if (reason === "unregistered") input.scope.registeredPaths = [input.workspacePath];
      return true;
    });
    expect(result).toEqual({ outcome: "blocked", reason });
    expect(input.archiveProject).not.toHaveBeenCalled();
  },
);

test("rejects a main checkout even when it is a registered peer", async () => {
  const input = fixture();
  input.scope.currentWorkspacePaths = [input.worktreePath];
  expect(
    await inspectWorktreeRetirement({
      ...input,
      workspacePath: input.worktreePath,
      worktreePath: input.workspacePath,
    }),
  ).toEqual({ outcome: "blocked", reason: "unverified-peer" });
});
