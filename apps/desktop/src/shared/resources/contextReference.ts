import type { GitDiffSelection } from "../git/gitWorktree.ts";

// Identifies an existing resource. No contents, access grant, or execution policy.
export type ContextReference =
  | { kind: "file"; path: string }
  | ({ kind: "git-diff" } & GitDiffSelection);

// Identifies a requested new file; it is not a reservation or a filesystem grant.
export type OutputFileReference = { kind: "new-file"; path: string };
