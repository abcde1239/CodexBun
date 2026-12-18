export type GitComparisonTip = { ref: string; oid: string };
export type GitComparisonRefs = {
  head: GitComparisonTip | null;
  refs: GitComparisonTip[];
  truncated: boolean;
};
export type GitComparisonHistory = {
  commits: { oid: string; subject: string }[];
  truncated: boolean;
};
export type GitComparisonEndpoint = { tip: GitComparisonTip; commitOid: string };
export type GitComparisonSelection = {
  base: GitComparisonEndpoint;
  head: GitComparisonEndpoint;
  ignoreWhitespaceChanges?: boolean;
};
export type GitComparisonStats = {
  files: { path: string; lines: { added: number; removed: number } | null }[];
  truncated: boolean;
};
export type GitComparisonPatch =
  | { patch: string; truncated: false }
  | { patch: null; truncated: true };
