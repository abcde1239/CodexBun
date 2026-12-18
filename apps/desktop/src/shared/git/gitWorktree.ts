export type GitGroup = "staged" | "unstaged" | "untracked";
export type GitEntry = { path: string; group: GitGroup; status: string; originalPath?: string };
export type GitPushUpstream = { remote: string; ref: string; oid: string };
export type GitWorktreeStatus = {
  /** Read-only snapshot for user-run terminal guidance. */
  pushUpstream?: GitPushUpstream;
  /** The window has a native confirmation adapter and selected a primary repository. */
  boundedWrites?: true;
  /** HEAD (empty tree before the first commit) to index, never a partial working-tree total. */
  stagedLines?: { added: number; removed: number };
  isRepository: boolean;
  branch: string | null;
  entries: GitEntry[];
  truncated: boolean;
};
export type GitDiffSelection = { path: string; group: Exclude<GitGroup, "untracked"> };
export type GitWorktreeDiff = {
  text: string;
  truncated: boolean;
  whitespaceOnly?: true;
  unstageTicket?: string;
};
