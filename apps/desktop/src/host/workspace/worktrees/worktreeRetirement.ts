import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { discoverRegisteredGitWorktreePaths } from "../../tools/git/repository.ts";

export type WorktreeRetirementScope = {
  registeredPaths: readonly string[];
  currentWorkspacePaths: readonly string[];
  activeWorkspacePaths: readonly string[];
};

export type WorktreeRetirementInput = {
  workspacePath: string;
  worktreePath: string;
  readScope: () => WorktreeRetirementScope;
};

type Blocked = {
  outcome: "blocked";
  reason: "unregistered" | "current" | "active-session" | "unverified-peer";
};
type ArchiveAvailable = {
  outcome: "archive-available";
  worktreePath: string;
  deletionBlocked: "unverified-provenance";
};

function scopeBlock(input: WorktreeRetirementInput): Blocked | undefined {
  const { workspacePath, worktreePath } = input;
  const scope = input.readScope();
  if (
    !isAbsolute(workspacePath) ||
    !isAbsolute(worktreePath) ||
    !scope.registeredPaths.includes(workspacePath) ||
    !scope.registeredPaths.includes(worktreePath)
  )
    return { outcome: "blocked", reason: "unregistered" };
  const matchesTarget = (path: string) => relative(path, worktreePath) === "";
  if (matchesTarget(workspacePath) || scope.currentWorkspacePaths.some(matchesTarget))
    return { outcome: "blocked", reason: "current" };
  if (scope.activeWorkspacePaths.some(matchesTarget))
    return { outcome: "blocked", reason: "active-session" };
}

export async function inspectWorktreeRetirement(
  input: WorktreeRetirementInput,
): Promise<ArchiveAvailable | Blocked> {
  const blocked = scopeBlock(input);
  if (blocked) return blocked;
  const { workspacePath, worktreePath } = input;
  let peer: string | undefined;
  try {
    // A registered peer can also be the main checkout when the source is linked.
    if ((await lstat(join(worktreePath, ".git"))).isFile()) {
      [peer] = await discoverRegisteredGitWorktreePaths(workspacePath, [worktreePath]);
    }
  } catch {
    // Missing paths and unsupported layouts cannot establish a linked peer.
  }
  if (peer !== worktreePath) return { outcome: "blocked", reason: "unverified-peer" };
  return (
    scopeBlock(input) ?? {
      outcome: "archive-available",
      worktreePath,
      deletionBlocked: "unverified-provenance",
    }
  );
}

type ConfirmWorktreeArchive = (preview: Readonly<ArchiveAvailable>) => Promise<boolean>;

// Call under the host's scope reservation. The commit must synchronously update
// catalog metadata only and retain the workspace's saved thread records.
export async function retireWorktree(
  input: WorktreeRetirementInput & { archiveProject: (worktreePath: string) => void },
  confirmation: ConfirmWorktreeArchive,
): Promise<Blocked | { outcome: "cancelled" } | { outcome: "archived"; worktreePath: string }> {
  const request = { ...input };
  const preview = await inspectWorktreeRetirement(request);
  if (preview.outcome === "blocked") return preview;
  if ((await confirmation({ ...preview })) !== true) return { outcome: "cancelled" };
  const rechecked = await inspectWorktreeRetirement(request);
  if (rechecked.outcome === "blocked") return rechecked;
  const blocked = scopeBlock(request);
  if (blocked) return blocked;
  request.archiveProject(request.worktreePath);
  return { outcome: "archived", worktreePath: request.worktreePath };
}
