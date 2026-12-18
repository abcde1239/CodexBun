import type { RecoveryStatus } from "@shared/conversation/conversation.ts";
import type { openAppServer } from "../client/appServer.ts";
import { requestReceipt } from "../client/requestReceipt.ts";
import { hasRecordedCompletion } from "./turnTiming.ts";
import { matchesWorkspace } from "../threads/projectThreads/discovery.ts";

// Only the fixed recoveryNotice below is projected to the desktop.
export class LostTurnReceipt extends Error {
  readonly observed?: RecoveryStatus;
  constructor(
    observed?: RecoveryStatus,
    message = "Codex disconnected or returned an invalid turn receipt; delivery is unconfirmed.",
  ) {
    super(message);
    this.observed = observed;
  }
}
export const recoveryNotice: Record<RecoveryStatus, string> = {
  completed: "已核实原回合已完成。未重发消息，队列未自动继续。",
  interrupted: "已核实原回合已中断。中断不会撤销已执行的操作。",
  failed: "已核实原回合失败。请核对已执行的操作，未自动重试。",
  unknown: "无法核实原回合结果，消息可能已送达。请核对历史及实际操作，不会自动重试。",
  running: "核实时引擎报告原回合仍在运行，未重新派发。",
};

// An unconfirmed turn start retires its conversation. Keep that owner-level
// watchdog separate from receipt deadlines on connections that remain in use.
export async function boundedTurnStartReceipt<T>(work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new LostTurnReceipt()), 30_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// Only a live, matched thread + turn may attest running. A persisted in-progress
// item alone is not proof of liveness. Never match the tail by prompt or timestamp.
export async function inspectLiveTurn(
  request: Awaited<ReturnType<typeof openAppServer>>["request"],
  threadId: string,
  turnId: string,
  cwd: string,
  ephemeral: boolean,
): Promise<RecoveryStatus> {
  try {
    const result = await requestReceipt(
      request,
      "thread/read",
      { threadId, includeTurns: true },
      5_000,
    );
    const thread = result?.thread;
    if (
      !thread ||
      thread.id !== threadId ||
      thread.ephemeral !== ephemeral ||
      thread.archived === true ||
      !(await matchesWorkspace(thread.cwd, cwd)) ||
      !Array.isArray(thread.turns)
    )
      return "unknown";
    return classifyTurn(thread, turnId);
  } catch {
    return "unknown";
  }
}

// Caller must validate thread identity, ownership and working directory first.
export function classifyTurn(
  thread: { turns?: unknown; status?: unknown },
  turnId: string,
): RecoveryStatus {
  if (!Array.isArray(thread.turns)) return "unknown";
  const turns = thread.turns.filter(
    (t): t is { id: string; status?: unknown } =>
      !!t && typeof t === "object" && "id" in t && t.id === turnId,
  );
  if (turns.length !== 1) return "unknown";
  const status = turns[0]!.status;
  if (status === "completed" || status === "failed" || status === "interrupted")
    return hasRecordedCompletion(turns[0]) ? status : "unknown";
  const state = thread.status;
  return status === "inProgress" &&
    state &&
    typeof state === "object" &&
    "type" in state &&
    state.type === "active" &&
    thread.turns.at(-1) === turns[0]
    ? "running"
    : "unknown";
}
