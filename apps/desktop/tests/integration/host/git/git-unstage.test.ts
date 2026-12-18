import { repositorySeed } from "./repositorySeed";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import * as gitProcess from "@host/tools/git/process.ts";
import { unstageSelectedGitFile, type GitUnstageCandidate } from "@host/tools/git/unstage.ts";
import { readGitDiff } from "@host/tools/git/worktree.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0).reverse()) rmSync(root, { recursive: true, force: true });
});
function temp() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-unstage-")));
  roots.push(root);
  return root;
}
function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)),
  );
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Tester",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      ...args,
    ],
    {
      cwd,
      env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}
const path = "-图 [a].txt";
const selection = { path, group: "staged" } as const;
const seed = repositorySeed((root) => {
  git(root, "init", "--template=", "-q", "-b", "main");
  git(root, "config", "core.autocrlf", "false");
  for (const name of [path, "other.txt"]) writeFileSync(join(root, name), "base\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "base");
  for (const name of [path, "other.txt"]) writeFileSync(join(root, name), "staged edit\n");
  git(root, "add", ".");
});

function fixture() {
  const root = temp();
  seed(root);
  return root;
}
test("repository copies isolate the index, refs, config and working files", () => {
  const first = fixture();
  const second = fixture();
  const files = [".git/index", ".git/refs/heads/main", ".git/config", path];
  const read = (root: string) => files.map((name) => readFileSync(join(root, name)));
  const initial = read(first);
  // Write in place: Git's lock-and-rename would hide accidental hard links.
  for (const name of files) writeFileSync(join(first, name), "changed");
  expect(read(second)).toEqual(initial);
  expect(read(fixture())).toEqual(initial);
});

async function candidate(root: string): Promise<GitUnstageCandidate> {
  let result: GitUnstageCandidate | undefined;
  await readGitDiff(root, selection, false, (value) => {
    result = value;
  });
  if (!result) throw new Error("Fixture did not produce an eligible staged preview");
  return result;
}
const index = (root: string) => readFileSync(join(root, ".git", "index"));
const resetCalls = (calls: Parameters<typeof gitProcess.runGit>[]) =>
  calls.filter(([, args]) => args.includes("reset"));

test("resets exactly one literal index entry against immutable HEAD without refreshing or changing worktree bytes", async () => {
  const root = fixture();
  const expected = await candidate(root);
  const head = git(root, "rev-parse", "HEAD").toString().trim();
  const old = git(root, "rev-parse", `HEAD:${path}`);
  const other = git(root, "ls-files", "--stage", "-z", "--", "other.txt");
  const before = [path, "other.txt"].map((p) => readFileSync(join(root, p)));
  const spy = vi.spyOn(gitProcess, "runGit");
  await expect(unstageSelectedGitFile(root, expected, () => {})).resolves.toEqual({
    unstaged: true,
  });
  expect(resetCalls(spy.mock.calls)).toHaveLength(1);
  const args = resetCalls(spy.mock.calls)[0][1];
  expect(args).toContain("core.hooksPath=/dev/null");
  expect(args).toContain("core.fsmonitor=false");
  expect(args.slice(-6)).toEqual(["reset", "--quiet", "--no-refresh", head, "--", path]);
  expect(
    spy.mock.calls.some(([, call]) => call.includes("status") || call.includes("hash-object")),
  ).toBe(false);
  expect(git(root, "rev-parse", `:${path}`)).toEqual(old);
  expect(git(root, "ls-files", "--stage", "-z", "--", "other.txt")).toEqual(other);
  expect(git(root, "rev-parse", "HEAD").toString().trim()).toBe(head);
  expect([path, "other.txt"].map((p) => readFileSync(join(root, p)))).toEqual(before);
}, 45_000);

test("refuses stale blobs, partial staging, protected entries, index locks and split indexes without writing", async () => {
  const root = fixture();
  const prior = await candidate(root);
  writeFileSync(join(root, path), "replacement staged blob\n");
  git(root, "add", "--", path);
  const latest = await candidate(root);
  const spy = vi.spyOn(gitProcess, "runGit");
  async function refused(proof = latest) {
    const before = index(root);
    await expect(unstageSelectedGitFile(root, proof, () => {})).rejects.toThrow();
    expect(index(root)).toEqual(before);
    expect(resetCalls(spy.mock.calls)).toHaveLength(0);
  }
  await refused(prior);
  writeFileSync(join(root, path), "working only\n");
  await refused();
  writeFileSync(join(root, path), "replacement staged blob\n");
  git(root, "update-index", "--assume-unchanged", "--", path);
  await refused();
  git(root, "update-index", "--no-assume-unchanged", "--", path);
  git(root, "update-index", "--skip-worktree", "--", path);
  await refused();
  git(root, "update-index", "--no-skip-worktree", "--", path);
  const lock = join(root, ".git", "index.lock");
  writeFileSync(lock, "existing writer");
  await refused();
  expect(readFileSync(lock, "utf8")).toBe("existing writer");
  rmSync(lock);
  git(root, "update-index", "--split-index");
  await refused();
}, 60_000);

test("declines unborn, added and partially staged previews and blocks unsafe repository layouts before reset", async () => {
  const root = fixture();
  const proof = await candidate(root);
  const otherRoot = temp();
  const linked = join(otherRoot, "linked");
  git(root, "worktree", "add", "-qb", "second", linked);
  writeFileSync(join(linked, path), "staged edit\n");
  git(linked, "add", "--", path);
  const linkedProof = await candidate(linked);
  const unborn = temp();
  git(unborn, "init", "-q", "-b", "main");
  writeFileSync(join(unborn, path), "staged edit\n");
  git(unborn, "add", "--", path);
  const offer = vi.fn();
  await readGitDiff(unborn, selection, false, offer);
  writeFileSync(join(root, path), "working edit\n");
  await readGitDiff(root, selection, false, offer);
  expect(offer).not.toHaveBeenCalled();
  writeFileSync(join(root, path), "staged edit\n");
  const spy = vi.spyOn(gitProcess, "runGit");
  const before = index(root);
  await expect(unstageSelectedGitFile(linked, linkedProof, () => {})).rejects.toThrow();
  await expect(unstageSelectedGitFile(unborn, proof, () => {})).rejects.toThrow();
  const promisor = join(root, ".git", "objects", "pack", "unsupported.promisor");
  writeFileSync(promisor, "partial marker");
  await expect(unstageSelectedGitFile(root, proof, () => {})).rejects.toThrow();
  rmSync(promisor);
  git(root, "config", "filter.denied.clean", "not-a-permitted-command");
  await expect(unstageSelectedGitFile(root, proof, () => {})).rejects.toThrow();
  expect(index(root)).toEqual(before);
  expect(resetCalls(spy.mock.calls)).toHaveLength(0);
}, 60_000);

test("rejects a redirected project root", async () => {
  const root = fixture();
  const proof = await candidate(root);
  const wrapper = temp();
  const moved = join(wrapper, "moved");
  renameSync(root, moved);
  symlinkSync(moved, root, process.platform === "win32" ? "junction" : "dir");
  const before = index(moved);
  await expect(unstageSelectedGitFile(root, proof, () => {})).rejects.toThrow();
  expect(index(moved)).toEqual(before);
}, 45_000);

test("requires a current receipt and independent host consent, serializes the write, and never retries a failed reset", async () => {
  const root = fixture();
  const other = fixture();
  let picked = root;
  let declineConsent!: (allowed: boolean) => void;
  const pendingConsent = new Promise<boolean>((resolve) => {
    declineConsent = resolve;
  });
  const confirmUnstage = vi
    .fn<(workspacePath: string, path: string, signal: AbortSignal) => Promise<boolean>>()
    .mockReturnValueOnce(pendingConsent)
    .mockResolvedValue(true);
  const workspace = createWindowWorkspace(
    async () => [picked],
    undefined,
    undefined,
    undefined,
    undefined,
    confirmUnstage,
  );
  await workspace.selectWorkspace();
  try {
    const preview = () => workspace.getGitWorktreeDiff({ workspacePath: root, selection });
    const first = await preview();
    expect(first.unstageTicket).toBeTruthy();
    const request = {
      workspacePath: root,
      path,
      ticket: first.unstageTicket!,
      confirmed: true,
    } as const;
    await expect(
      workspace.unstageGitFile({ ...request, confirmed: false as unknown as true }),
    ).rejects.toThrow();
    await expect(workspace.unstageGitFile({ ...request, path: "other.txt" })).rejects.toThrow();
    await expect(workspace.unstageGitFile({ ...request, workspacePath: other })).rejects.toThrow();
    picked = other;
    await workspace.selectWorkspace();
    picked = root;
    await workspace.selectWorkspace();
    await expect(workspace.unstageGitFile(request)).rejects.toThrow();
    expect(confirmUnstage).not.toHaveBeenCalled();

    const realGit = gitProcess.runGit;
    const spy = vi.spyOn(gitProcess, "runGit");
    const before = index(root);
    const denied = { ...request, ticket: (await preview()).unstageTicket! };
    expect(denied.ticket).toBeTruthy();
    const refused = expect(workspace.unstageGitFile(denied)).rejects.toThrow(/未获得应用内审批/);
    try {
      await expect(workspace.unstageGitFile(denied)).rejects.toThrow(/项目正忙/);
      await expect(workspace.selectWorkspace()).rejects.toThrow();
      expect(confirmUnstage).toHaveBeenCalledWith(root, path, expect.any(AbortSignal));
      expect(resetCalls(spy.mock.calls)).toHaveLength(0);
    } finally {
      declineConsent(false);
      await refused;
    }
    expect(index(root)).toEqual(before);
    await expect(workspace.unstageGitFile(denied)).rejects.toThrow(/暂存预览已失效/);
    expect(confirmUnstage).toHaveBeenCalledTimes(1);

    const current = { ...request, ticket: (await preview()).unstageTicket! };
    expect(current.ticket).toBeTruthy();
    let reachedReset!: () => void;
    let failReset!: () => void;
    const entered = new Promise<void>((resolve) => {
      reachedReset = resolve;
    });
    const waitForTest = new Promise<void>((resolve) => {
      failReset = resolve;
    });
    spy.mockImplementation(async (exe, args, ...options) => {
      if (!args.includes("reset")) return realGit(exe, args, ...options);
      reachedReset();
      await waitForTest;
      throw new gitProcess.GitReadError("index lock held");
    });
    const write = workspace.unstageGitFile(current);
    const rejected = expect(write).rejects.toThrow(/不会自动重试/);
    try {
      await Promise.race([entered, write]);
      await expect(workspace.unstageGitFile(current)).rejects.toThrow();
      picked = other;
      await expect(workspace.selectWorkspace()).rejects.toThrow();
      expect(workspace.getWorkspace()?.path).toBe(root);
    } finally {
      failReset();
      await rejected;
    }
    await expect(workspace.unstageGitFile(current)).rejects.toThrow();
    expect(resetCalls(spy.mock.calls)).toHaveLength(1);
    expect(index(root)).toEqual(before);
    expect(confirmUnstage).toHaveBeenCalledTimes(2);
    expect((await workspace.selectWorkspace())?.path).toBe(other);

    // Even an affirmative adapter result must not survive the loss of its window owner.
    const otherBefore = index(other);
    const latePreview = await workspace.getGitWorktreeDiff({ workspacePath: other, selection });
    expect(latePreview.unstageTicket).toBeTruthy();
    let approveLate!: (allowed: boolean) => void;
    const lateConsent = new Promise<boolean>((resolve) => {
      approveLate = resolve;
    });
    confirmUnstage.mockReturnValueOnce(lateConsent);
    const late = workspace.unstageGitFile({
      ...request,
      workspacePath: other,
      ticket: latePreview.unstageTicket!,
    });
    const rejectedLate = expect(late).rejects.toThrow(/项目已切换/);
    await Promise.resolve();
    const closing = workspace.close();
    approveLate(true);
    await rejectedLate;
    await closing;
    expect(confirmUnstage).toHaveBeenCalledTimes(3);
    expect(confirmUnstage.mock.calls[2][2].aborted).toBe(true);
    expect(resetCalls(spy.mock.calls)).toHaveLength(1);
    expect(index(other)).toEqual(otherBefore);
  } finally {
    await workspace.close();
  }
}, 60_000);
