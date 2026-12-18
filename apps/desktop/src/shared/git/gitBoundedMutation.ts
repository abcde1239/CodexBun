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
