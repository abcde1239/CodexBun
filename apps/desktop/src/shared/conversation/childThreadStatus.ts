export type ChildTask = {
  id: string;
  name?: string;
  task?: string;
  preview?: string;
  state: "running" | "completed" | "failed" | "interrupted" | "unknown";
  activeTurnId?: string;
};
export type ChildTasksRequest = {
  workspacePath: string;
  parentThreadId: string;
  childIds: string[];
};
export type ChildTasksSnapshot = { live: boolean; tasks: ChildTask[] };
export type StopChildTaskRequest = {
  workspacePath: string;
  parentThreadId: string;
  childThreadId: string;
  expectedTurnId: string;
};
