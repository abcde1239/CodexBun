import type {
  GitComparisonTip,
  GitComparisonSelection,
  GitComparisonRefs,
  GitComparisonHistory,
  GitComparisonStats,
  GitComparisonPatch,
} from "@shared/git/gitComparison.ts";
import type {
  GitDiffSelection,
  GitWorktreeDiff,
  GitWorktreeStatus,
} from "@shared/git/gitWorktree.ts";
import type { GitProcessStoppedError } from "./process.ts";
import type { GitUnstageCandidate } from "./unstage.ts";

export type ComparisonQuery =
  | { kind: "refs" }
  | { kind: "history"; tip: GitComparisonTip }
  | { kind: "stats"; selection: GitComparisonSelection }
  | { kind: "patch"; selection: GitComparisonSelection; path: string };
export type ComparisonResults = {
  refs: GitComparisonRefs;
  history: GitComparisonHistory;
  stats: GitComparisonStats;
  patch: GitComparisonPatch;
};
export type ComparisonReply = {
  [K in keyof ComparisonResults]: { kind: K; value: ComparisonResults[K] };
}[keyof ComparisonResults];
export type WorktreeRequest = { id: number } & (
  | { kind: "comparison"; cwd: string; generation: number; query: ComparisonQuery }
  | { kind: "cancel" }
  | { kind: "status"; cwd: string }
  | {
      kind: "diff";
      cwd: string;
      selection: GitDiffSelection;
      ignoreWhitespace: boolean;
      listedModification: boolean;
    }
);
export type WorktreeReply = { id: number } & (
  | ({ kind: "stopped" } & Pick<GitProcessStoppedError, "reason" | "termination">)
  | { kind: "comparison"; result: ComparisonReply }
  | { kind: "error"; message: string }
  | { kind: "status"; status: GitWorktreeStatus }
  | { kind: "diff"; diff: GitWorktreeDiff; candidate?: GitUnstageCandidate }
);
