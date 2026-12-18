export const states = [
  "running",
  "awaitingApproval",
  "completed",
  "failed",
  "interrupted",
  "unknown",
] as const;
export type State = (typeof states)[number];
export type Snapshot = {
  shareId: string;
  revision: number;
  state: State;
  updatedAt: number;
  device: string;
  task: string;
};
export type View = { snapshot: Snapshot | null; lastSeenAt: number | null; online: boolean };
export function validAlias(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= 64 &&
    !/[\p{C}]/u.test(value)
  );
}
export function isSnapshot(value: unknown): value is Snapshot {
  if (!value || typeof value !== "object") return false;
  const s = value as Partial<Snapshot>;
  return (
    Object.keys(s).length === 6 &&
    typeof s.shareId === "string" &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s.shareId) &&
    Number.isSafeInteger(s.revision) &&
    s.revision! > 0 &&
    states.some((state) => state === s.state) &&
    Number.isSafeInteger(s.updatedAt) &&
    s.updatedAt! > 0 &&
    s.updatedAt! <= 8.64e15 &&
    validAlias(s.device) &&
    validAlias(s.task)
  );
}
