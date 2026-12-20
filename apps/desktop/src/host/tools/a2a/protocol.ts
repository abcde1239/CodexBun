export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export class InvalidReceipt extends Error {
  constructor() {
    super("Invalid A2A receipt");
  }
}
const states = [
  "submitted",
  "working",
  "input-required",
  "auth-required",
  "completed",
  "canceled",
  "rejected",
  "failed",
  "unknown",
] as const;
export type TaskState = (typeof states)[number];
export function wireState(value: TaskState) {
  return "TASK_STATE_" + value.toUpperCase().replaceAll("-", "_");
}
export function taskState(status: unknown, modern: boolean): TaskState {
  const raw = record(status) ? status.state : undefined;
  const state = states.find((value) => raw === (modern ? wireState(value) : value));
  if (!state) throw new InvalidReceipt();
  return state;
}
export function taskKey(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 512) throw new InvalidReceipt();
  return value;
}
