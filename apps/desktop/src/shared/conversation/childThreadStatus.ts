export const childTaskBatchSize = 12;
export const childTaskReviewBatches = 4;
export type ChildTaskReview = { id: string; index: number; count: number };
export type ChildTask = {
  id: string;
  name?: string;
  task?: string;
  preview?: string;
  state: "running" | "completed" | "failed" | "interrupted" | "unknown";
  activeTurnId?: string;
  /** Latest confirmed child-thread answer, not a result bound to its original delegation. */
  result?: { text: string; truncated: boolean };
  effects?: { coverage: "complete" | "partial" | "unavailable"; files: number; tools: number };
};
export type ChildTasksRequest = {
  workspacePath: string;
  parentThreadId: string;
  childIds: string[];
  review?: ChildTaskReview;
};
export type ChildTasksSnapshot = {
  /** Opaque owner/connection epoch; compare all batches in a refresh, never use for control. */
  generation?: string;
  live: boolean;
  tasks: ChildTask[];
  /** Same-path writes across bounded thread histories; no claim of simultaneous writes. */
  overlaps?: { childId: string; paths: number }[];
};
export type StopChildTaskRequest = {
  workspacePath: string;
  parentThreadId: string;
  childThreadId: string;
  expectedTurnId: string;
};
