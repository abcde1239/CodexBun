export type GitBoundedMutation =
  | { kind: "stage"; path: string; preview: string }
  | { kind: "stage-tracked" }
  | { kind: "restore"; path: string; preview: string }
  | { kind: "commit"; branch: string; paths: string[]; message: string }
  | {
      kind: "worktree";
      branch: string;
      name: string;
      steps?: import("./localChatWorktree.ts").WorktreeCreationSteps;
    };

export type GitBoundedMutationRequest = { workspacePath: string; action: GitBoundedMutation };

export type GitBoundedMutationResult =
  | { outcome: "cancelled" }
  | { outcome: "staged" }
  | { outcome: "staged-tracked"; count: number }
  | { outcome: "restored" }
  | { outcome: "committed" }
  | { outcome: "worktree-created"; path: string; commit?: string; initialization?: string };

export const commitMessageLimit = 2048;
export function validCommitMessage(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= commitMessageLimit &&
    value === value.trim() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replaceAll("\n", ""))
  );
}
export function withinCommitBudget(paths: readonly string[]) {
  return paths.length > 0 && paths.length <= 128 && paths.join("\n").length <= 12_288;
}
