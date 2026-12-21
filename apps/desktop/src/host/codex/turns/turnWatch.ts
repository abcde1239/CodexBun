import type { ConversationEvent, TurnConnection } from "@shared/conversation/conversation.ts";
import type { openAppServer } from "../client/appServer.ts";
import { requestReceipt } from "../client/requestReceipt.ts";
import { inspectLiveTurn, LostTurnReceipt } from "./turnReconciliation.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];

// One timer per live turn. Progress moves the deadline without allocating a
// timer per token. Only a correlated receipt can prove the outcome of a send.
export function watchTurn({
  request,
  threadId,
  turnId,
  cwd,
  ephemeral,
  show,
  lost,
}: {
  request: Request;
  threadId: string;
  turnId: string;
  cwd: string;
  ephemeral: boolean;
  show: (connection: TurnConnection) => void;
  lost: (reason: LostTurnReceipt) => void;
}) {
  const waiting = new Set<string>();
  const tools = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let checking: AbortController | undefined;
  let due = 0;
  let closed = false;
  let terminal = false;
  let retried = false;
  let announced = false;
  let previousIdle = false;
  let retrying = false;
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    checking?.abort();
    checking = undefined;
  }
  function schedule(ms: number) {
    const next = Date.now() + ms;
    if (timer !== undefined && next < due) {
      clearTimeout(timer);
      timer = undefined;
    }
    due = next;
    timer ??= setTimeout(tick, ms);
  }
  function tick() {
    timer = undefined;
    if (closed) return;
    const remaining = due - Date.now();
    if (remaining > 0) {
      schedule(remaining);
      return;
    }
    checking = new AbortController();
    void probe(checking.signal);
  }
  async function probe(signal: AbortSignal) {
    if (terminal) {
      const result = await inspectLiveTurn(request, threadId, turnId, cwd, ephemeral);
      if (!signal.aborted) lost(new LostTurnReceipt(result));
      return;
    }
    const expired = new Error("Thread probe timed out");
    const receipt = await requestReceipt(
      request,
      "thread/read",
      { threadId, includeTurns: false },
      5000,
      { signal, failure: () => expired },
    ).catch((error: unknown) => (error === expired ? ("expired" as const) : undefined));
    if (signal.aborted) return;
    if (receipt === "expired") {
      if (retried) {
        lost(new LostTurnReceipt());
        return;
      }
      retried = true;
      checking = undefined;
      schedule(10_000);
      show({ label: "正在核对连接", detail: "本地引擎未响应，正在再次检查连接。" });
      return;
    }
    const thread = receipt?.thread;
    const status =
      thread?.id === threadId &&
      typeof thread.status === "object" &&
      thread.status &&
      "type" in thread.status
        ? thread.status.type
        : undefined;
    if (status === "idle") {
      const outcome = await inspectLiveTurn(request, threadId, turnId, cwd, ephemeral);
      if (signal.aborted) return;
      if (outcome !== "running" && (outcome !== "unknown" || previousIdle)) {
        lost(new LostTurnReceipt(outcome));
        return;
      }
      previousIdle = outcome === "unknown";
    } else previousIdle = false;
    checking = undefined;
    schedule(previousIdle ? 10_000 : 60_000);
    const notify = retried || (!tools.size && !announced && !retrying);
    retried = false;
    if (notify) {
      announced = true;
      show({
        label: "正在等待响应",
        detail:
          status === "active"
            ? "这次回复可能需要多一点时间，暂时不用重新发送。"
            : "暂时无法确认回合状态，未重复发送请求。",
      });
    }
  }
  schedule(30_000);
  return {
    observe(event: ConversationEvent) {
      if (
        closed ||
        terminal ||
        !("turnId" in event) ||
        event.turnId !== turnId ||
        event.threadId !== threadId ||
        event.type === "turn" ||
        (event.type === "delta" && !event.text)
      )
        return;
      if (checking || retried) cancel();
      announced = retried = previousIdle = false;
      retrying = event.type === "connection";
      if ("approvalKey" in event) {
        if (event.type === "commandApprovalRequested" || event.type === "fileApprovalRequested")
          waiting.add(event.approvalKey);
        else waiting.delete(event.approvalKey);
      } else if ("questionKey" in event) {
        if (event.type === "planQuestionRequested") waiting.add(event.questionKey);
        else waiting.delete(event.questionKey);
      } else if (
        event.type === "commandStarted" ||
        event.type === "commandCompleted" ||
        event.type === "mcpToolCall" ||
        event.type === "collabActivity" ||
        (event.type === "toolDetail" && event.toolType === "dynamicToolCall")
      ) {
        const key = `item:${event.itemId}`;
        if (
          event.type === "commandStarted" ||
          ("stage" in event && event.stage === "started") ||
          (event.type === "toolDetail" && event.status === "inProgress")
        )
          tools.add(key);
        else tools.delete(key);
      }
      if (waiting.size) cancel();
      else schedule(30_000);
    },
    // Non-retry errors normally precede turn/completed. Don't invent a failure
    // or leave the send slot occupied indefinitely when that packet is lost.
    expectTerminal() {
      if (closed || terminal) return;
      terminal = true;
      cancel();
      schedule(5_000);
    },
    close() {
      closed = true;
      cancel();
      waiting.clear();
      tools.clear();
    },
  };
}
