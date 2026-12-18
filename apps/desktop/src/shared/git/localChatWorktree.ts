import type { GitComparisonTip } from "./gitComparison.ts";
import type { Workspace } from "../workspace/workspace.ts";

export type LocalPreparation = (
  | { status: "missing" | "unavailable" }
  | { status: "review"; relativePath: string; text: string }
) & { initialization?: string };
export type CreatedManagedWorktree = Workspace & { initialization?: string };
export type WorktreeCreationSteps = {
  fetchRemote?: string;
  environmentAction?: { id: string; revision: string };
};
export type LocalChatWorktree = { workspace: Workspace; preparation: LocalPreparation };

export type LocalChatWorktreeOptions = {
  branches: GitComparisonTip[];
  truncated: boolean;
};

export type LocalChatWorktreeRequest = {
  workspacePath: string;
  base: GitComparisonTip;
  directoryPrefix?: string;
  steps?: WorktreeCreationSteps;
};

export function selectedWorktreeSteps(steps?: WorktreeCreationSteps) {
  return steps?.fetchRemote || steps?.environmentAction ? { steps } : {};
}

export function validWorktreeDirectoryPrefix(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9-]{0,18}$/.test(value);
}
