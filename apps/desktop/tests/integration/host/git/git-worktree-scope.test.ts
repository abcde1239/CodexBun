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
  expect(readGitDiff).toHaveBeenCalledWith("A", selection, true, expect.any(Function));
  const gate = Promise.withResolvers<GitWorktreeStatus>();
  vi.mocked(readGitStatus).mockReturnValueOnce(gate.promise);
  const pending = api.getGitWorktreeStatus(a);
  expect(readGitStatus).toHaveBeenCalledWith("A");
  await api.selectWorkspace();
  gate.resolve({ isRepository: true, branch: "main", entries: [], truncated: false });
  await expect(pending).rejects.toThrow();
  await api.close();
  await expect(api.getGitWorktreeStatus({ workspacePath: "B" })).rejects.toThrow();
  expect(readGitStatus).toHaveBeenCalledTimes(1);
});
