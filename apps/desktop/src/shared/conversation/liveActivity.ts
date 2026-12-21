import { turnErrorStatus, type DesktopConversationEvent } from "./conversation.ts";
export const recentLifetime = 30 * 60 * 1000;
export type Activity = {
  path: string;
  thread: string;
  request: string;
  sideParent?: string;
  childOf?: string;
  at: number;
  pending: Map<string, "approval" | "question">;
  result?: "completed" | "failed" | "unknown";
};
export function activityStatus(row: Activity) {
  return row.result ?? row.pending.values().next().value ?? "running";
}
export type ActivityView = Pick<
  Activity,
  "path" | "thread" | "sideParent" | "childOf" | "at" | "result"
> & { status: ReturnType<typeof activityStatus> };
export type ActivitySnapshot = { revision: number; rows: ActivityView[] };
export function createActivityIndex() {
  let rows: Activity[] = [];
  let revision = 0;
  function snapshot(): ActivitySnapshot {
    rows = pruneActivity(rows, Date.now());
    return {
      revision,
      rows: rows.map((row) => ({
        path: row.path,
        thread: row.thread,
        sideParent: row.sideParent,
        childOf: row.childOf,
        at: row.at,
        result: row.result,
        status: activityStatus(row),
      })),
    };
  }
  return {
    snapshot,
    observe(message: DesktopConversationEvent) {
      const next = updateActivity(rows, message, Date.now());
      if (next === rows) return;
      rows = next;
      revision++;
      return snapshot();
    },
  };
}
export function pruneActivity<T extends Pick<Activity, "result" | "at">>(rows: T[], now: number) {
  let count = 0;
  return rows
    .filter((row) => !row.result || (now - row.at < recentLifetime && ++count <= 5))
    .slice(0, 256);
}
// Keep only routing keys. Stream deltas, prompts and command bodies never enter this projection.
export function updateActivity(rows: Activity[], message: DesktopConversationEvent, now: number) {
  const { workspacePath: path, requestId: request, event: e } = message;
  if (!isActivityEvent(e.type)) return rows;
  const sideParent = message.sideChat ? message.sideParent : undefined;
  if (message.sideChat && !sideParent) return rows;
  if (e.type === "childThreadsCreated" || e.type === "subAgentCompleted") {
    if (message.sideChat) return rows;
    const completed = e.type === "subAgentCompleted";
    const children = completed ? [e.childThreadId] : e.childThreadIds;
    const next = rows.slice();
    for (const child of new Set(children)) {
      if (!child || child === e.threadId) continue;
      const old = next.find((r) => r.path === path && r.thread === child);
      if (old && (!completed || old.childOf !== e.threadId || old.result === "completed")) continue;
      if (old) next.splice(next.indexOf(old), 1);
      next.unshift({
        path,
        thread: child,
        childOf: e.threadId,
        request: JSON.stringify([request, child]),
        at: now,
        pending: new Map(),
        ...(completed && { result: "completed" as const }),
      });
    }
    return pruneActivity(next, now);
  }
  const previous = rows.find(
    (row) =>
      row.path === path && row.request === request && row.sideParent === sideParent && !row.childOf,
  );
  if (previous?.result) return rows;
  const thread = "threadId" in e ? e.threadId : previous?.thread;
  if (!thread || thread === sideParent || (previous && previous.thread !== thread)) return rows;
  const current = rows.find((row) => row.path === path && row.thread === thread);
  if (current && current.request !== request && e.type !== "turn") return rows;
  // Once the parent stream closes a missing child receipt is not evidence of success.
  if (!sideParent && (e.type === "completed" || e.type === "error" || e.type === "interrupted")) {
    rows = rows.map((item) =>
      item.path === path && item.childOf === thread && !item.result
        ? { ...item, result: "unknown" as const, at: now }
        : item,
    );
  }
  const row: Activity = {
    path,
    thread,
    request,
    sideParent,
    at: now,
    pending: new Map(previous?.pending),
  };
  switch (e.type) {
    case "turn":
      if (previous) return rows;
      break;
    case "commandApprovalRequested":
    case "fileApprovalRequested":
      row.pending.set("a:" + e.approvalKey, "approval");
      break;
    case "planQuestionRequested":
      row.pending.set("q:" + e.questionKey, "question");
      break;
    case "planQuestionClosed":
      if (!row.pending.delete("q:" + e.questionKey)) return rows;
      break;
    case "commandApprovalClosed":
    case "fileApprovalClosed":
      if (!row.pending.delete("a:" + e.approvalKey)) return rows;
      break;
    case "completed":
      row.result = "completed";
      break;
    case "interrupted":
      return pruneActivity(
        rows.filter((item) => item !== previous),
        now,
      );
    case "error": {
      const status = turnErrorStatus(e);
      if (status === "interrupted")
        return pruneActivity(
          rows.filter((item) => item !== previous),
          now,
        );
      row.result = status;
      break;
    }
    default:
      return rows;
  }
  if (row.result) row.pending.clear();
  return pruneActivity([row, ...rows.filter((item) => item !== current)], now);
}
export function isActivityEvent(type: DesktopConversationEvent["event"]["type"]) {
  return [
    "childThreadsCreated",
    "subAgentCompleted",
    "turn",
    "commandApprovalRequested",
    "fileApprovalRequested",
    "planQuestionRequested",
    "commandApprovalClosed",
    "fileApprovalClosed",
    "planQuestionClosed",
    "completed",
    "interrupted",
    "error",
  ].includes(type);
}

// The first RPC can arrive after a live update, including an empty snapshot.
export function newerActivity(listener: (snapshot: ActivitySnapshot) => void) {
  let revision = -1;
  function receive(snapshot: ActivitySnapshot) {
    if (snapshot.revision <= revision) return;
    revision = snapshot.revision;
    listener(snapshot);
  }
  return receive;
}
