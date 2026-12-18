import type { GitDiffSelection } from "@shared/git/gitWorktree";
import type { GitComparisonSelection, GitComparisonTip } from "@shared/git/gitComparison";
import { getDesktopRpc } from "../platform/electrobun";

export async function getGitWorktreeStatus(workspacePath: string) {
  return (await getDesktopRpc()).request.getGitWorktreeStatus(
    { workspacePath },
    { maxRequestTime: 30_000 },
  );
}
export async function getRegisteredGitWorktrees(workspacePath: string) {
  return (await getDesktopRpc()).request.getRegisteredGitWorktrees(
    { workspacePath },
    { maxRequestTime: 45_000 },
  );
}

export async function openRegisteredGitWorktree(workspacePath: string, worktreePath: string) {
  return (await getDesktopRpc()).request.openRegisteredGitWorktree(
    { workspacePath, worktreePath },
    { maxRequestTime: 75_000 },
  );
}

export async function getGitWorktreeDiff(
  workspacePath: string,
  selection: GitDiffSelection,
  ignoreWhitespaceChanges: boolean,
) {
  return (await getDesktopRpc()).request.getGitWorktreeDiff(
    { workspacePath, selection, ignoreWhitespaceChanges },
    { maxRequestTime: 45_000 },
  );
}

export async function getGitComparisonRefs(workspacePath: string) {
  return (await getDesktopRpc()).request.getGitComparisonRefs(
    { workspacePath },
    { maxRequestTime: 30_000 },
  );
}

export async function getGitComparisonHistory(workspacePath: string, tip: GitComparisonTip) {
  return (await getDesktopRpc()).request.getGitComparisonHistory(
    { workspacePath, tip },
    { maxRequestTime: 45_000 },
  );
}

export async function getGitComparisonStats(
  workspacePath: string,
  selection: GitComparisonSelection,
) {
  return (await getDesktopRpc()).request.getGitComparisonStats(
    { workspacePath, selection },
    { maxRequestTime: 45_000 },
  );
}

export async function getGitComparisonPatch(
  workspacePath: string,
  selection: GitComparisonSelection,
  path: string,
) {
  return (await getDesktopRpc()).request.getGitComparisonPatch(
    { workspacePath, selection, path },
    { maxRequestTime: 45_000 },
  );
}

export async function runBoundedGitMutation(
  workspacePath: string,
  action: import("@shared/git/gitBoundedMutation").GitBoundedMutation,
) {
  return (await getDesktopRpc()).request.runBoundedGitMutation(
    { workspacePath, action },
    { maxRequestTime: action.kind === "worktree" && action.steps ? Infinity : 150_000 },
  );
}
