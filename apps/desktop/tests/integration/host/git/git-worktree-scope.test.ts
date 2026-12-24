import { gitPreviewReads } from "@host/workspace/projects/gitPreviewReads.ts";
import { expect, test, vi } from "vite-plus/test";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { readGitStatus, readGitDiff } from "@host/tools/git/worktree.ts";
import type { GitWorktreeStatus } from "@shared/git/gitWorktree.ts";

vi.mock("@host/tools/git/worktree.ts", () => ({ readGitStatus: vi.fn(), readGitDiff: vi.fn() }));

test("only the current window selection can start or receive a Git read", async () => {
  const pick = vi.fn().mockResolvedValueOnce(["A"]).mockResolvedValueOnce(["B"]);
  const api = createWindowWorkspace(pick);
  const a = { workspacePath: "A" };
  await expect(api.getGitWorktreeStatus(a)).rejects.toThrow();
  expect(readGitStatus).not.toHaveBeenCalled();
  await api.selectWorkspace();
  await expect(
    api.getGitWorktreeDiff({ workspacePath: "B", selection: { path: "file", group: "staged" } }),
  ).rejects.toThrow();
  expect(readGitDiff).not.toHaveBeenCalled();
  const selection = { path: "file", group: "staged" } as const;
  vi.mocked(readGitDiff).mockResolvedValueOnce({
    text: "",
    truncated: false,
    whitespaceOnly: true,
  });
  await expect(
    api.getGitWorktreeDiff({ ...a, selection, ignoreWhitespaceChanges: true }),
  ).resolves.toMatchObject({ whitespaceOnly: true });
  expect(readGitDiff).toHaveBeenCalledWith(
    "A",
    selection,
    true,
    expect.any(Function),
    expect.objectContaining({ listedModification: false }),
  );
  const gate = Promise.withResolvers<GitWorktreeStatus>();
  vi.mocked(readGitStatus).mockReturnValueOnce(gate.promise);
  const pending = api.getGitWorktreeStatus(a);
  expect(readGitStatus).toHaveBeenCalledWith("A", expect.any(AbortSignal));
  await api.selectWorkspace();
  expect(vi.mocked(readGitStatus).mock.calls[0][1]?.aborted).toBe(true);
  gate.resolve({ isRepository: true, branch: "main", entries: [], truncated: false });
  await expect(pending).rejects.toThrow();
  await api.close();
  await expect(api.getGitWorktreeStatus({ workspacePath: "B" })).rejects.toThrow();
  expect(readGitStatus).toHaveBeenCalledTimes(1);
});

test("rapid preview changes drain the old request and dispatch only the last pending selection", async () => {
  const api = createWindowWorkspace(async () => ["A"]);
  await api.selectWorkspace();
  const first = Promise.withResolvers<{ text: string; truncated: boolean }>();
  const diff = vi
    .mocked(readGitDiff)
    .mockClear()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ text: "latest", truncated: false });
  const preview = (path: string) =>
    api.getGitWorktreeDiff({ workspacePath: "A", selection: { path, group: "unstaged" } });
  try {
    vi.mocked(readGitStatus).mockResolvedValue({
      isRepository: true,
      branch: "main",
      truncated: false,
      entries: [{ group: "unstaged", status: "M", path: "9" }],
    });
    await api.getGitWorktreeStatus({ workspacePath: "A" });
    const burst = Promise.allSettled(Array.from({ length: 10 }, (_, i) => preview(String(i))));
    expect(diff).toHaveBeenCalledTimes(1);
    expect(diff.mock.calls[0][4]?.signal.aborted).toBe(true);
    first.resolve({ text: "late", truncated: false });
    const results = await burst;
    expect(results.slice(0, 9).every((result) => result.status === "rejected")).toBe(true);
    expect(results[9]).toMatchObject({ status: "fulfilled", value: { text: "latest" } });
    expect(diff.mock.calls.map((call) => call[1].path)).toEqual(["0", "9"]);
    expect(diff.mock.calls[1][4]?.listedModification).toBe(true);
    vi.mocked(readGitStatus).mockResolvedValue({
      isRepository: true,
      branch: "main",
      truncated: true,
      entries: [{ group: "unstaged", status: "M", path: "9" }],
    });
    await api.getGitWorktreeStatus({ workspacePath: "A" });
    await preview("9");
    expect(diff.mock.calls[2][4]?.listedModification).toBe(false);
  } finally {
    first.resolve({ text: "", truncated: false });
    await api.close();
  }
});

test("a late status cannot restore invalidated preview hints", async () => {
  const reads = gitPreviewReads();
  const owner = {};
  const snapshot = reads.invalidateList();
  reads.invalidateList();
  reads.remember(
    owner,
    {
      isRepository: true,
      branch: "main",
      entries: [{ group: "unstaged", path: "a", status: "M" }],
      truncated: false,
    },
    snapshot,
  );
  const load = vi.fn(async () => ({ text: "", truncated: false }));
  await reads.run(owner, "a", load);
  expect(load).toHaveBeenCalledWith(expect.anything(), false);
});

test("a synchronous preview failure releases its cancellation handler", async () => {
  const reads = gitPreviewReads();
  const aborted = vi.fn();
  await expect(
    reads.run({}, "a", (signal) => {
      signal.addEventListener("abort", aborted);
      throw Error("read failed");
    }),
  ).rejects.toThrow("read failed");
  reads.cancel();
  expect(aborted).not.toHaveBeenCalled();
});
