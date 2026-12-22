import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { CONTINUE_PROMPT } from "@shared/conversation/conversation.ts";
import { openAppServer, type Packet } from "../client/appServer.ts";

export const unsafeContinuation =
  "未发送继续请求：无法确认上一回合没有未核实的操作。请先核对结果，再明确发送新消息。";
export const alreadyContinued =
  "未发送继续请求：上一回合已经尝试继续。请先核对结果，再明确发送新消息。";

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

// This is an allowlist of non-executing items, not a tool/status classifier. In
// particular a completed, failed, or cancelled tool may already have committed.
function inertThreadItem(value: unknown) {
  const item = record(value);
  if (!item || !validId(item.id)) return false;
  switch (item.type) {
    case "userMessage":
      return (
        Array.isArray(item.content) &&
        item.content.length > 0 &&
        item.content.every((entry: unknown) => {
          const part = record(entry);
          return (
            part?.type === "text" && typeof part.text === "string" && part.text !== CONTINUE_PROMPT
          );
        })
      );
    case "agentMessage":
    case "plan":
      return typeof item.text === "string";
    case "reasoning":
      return stringArray(item.summary) && stringArray(item.content);
    default:
      return false;
  }
}

function stringArray(value: unknown) {
  return Array.isArray(value) && value.every((entry: unknown) => typeof entry === "string");
}

// Raw response items include function/custom calls that may be absent from the
// visible item stream. Engine-generated developer tool declarations do not
// execute tools; the pinned router dispatches distinct call item types.
function inertResponseItem(value: unknown) {
  const item = record(value);
  if (item?.type === "reasoning") return Array.isArray(item.summary);
  if (item?.type === "additional_tools")
    return (
      item.role === "developer" &&
      Array.isArray(item.tools) &&
      item.tools.every((tool: unknown) => record(tool) !== undefined)
    );
  return (
    item?.type === "message" &&
    (item.role === "user" || item.role === "assistant" || item.role === "developer") &&
    Array.isArray(item.content) &&
    item.content.length > 0 &&
    item.content.every((entry: unknown) => {
      const part = record(entry);
      return (
        (part?.type === "input_text" || part?.type === "output_text") &&
        typeof part.text === "string"
      );
    })
  );
}

function inertItems(value: unknown, requireUserMessage = false) {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  let hasUserMessage = false;
  for (const valueItem of value as unknown[]) {
    const entry = record(valueItem);
    if (!entry || !validId(entry.id) || !inertThreadItem(entry) || ids.has(entry.id)) return false;
    ids.add(entry.id);
    if (entry.type === "userMessage") hasUserMessage = true;
  }
  return !requireUserMessage || hasUserMessage;
}

const inertThreadNotifications = new Set([
  "thread/name/updated",
  "thread/settings/updated",
  "thread/status/changed",
]);

const inertTurnNotifications = new Set([
  "item/agentMessage/delta",
  "item/plan/delta",
  "item/reasoning/summaryTextDelta",
  "item/reasoning/summaryPartAdded",
  "item/reasoning/textDelta",
  "turn/plan/updated",
  "thread/tokenUsage/updated",
  "rawResponse/completed",
]);

// Observe the exact sending connection before display projection/early-event
// buffering. Keep only IDs/booleans; do not retain commands, args or outputs.
export function observeRecoverySource(threadId: string) {
  let unsafe = false;
  let started: string | undefined;
  let observedTurnId: string | undefined;
  let sawRawUserMessage = false;
  let interrupted: string | undefined;
  return {
    observe({ method, params }: Packet) {
      if (unsafe || params?.threadId !== threadId || !method) return;
      if (method === "turn/started" || method === "turn/completed") {
        const turn = record(params.turn);
        if (
          !turn ||
          !validId(turn.id) ||
          (observedTurnId && observedTurnId !== turn.id) ||
          !inertItems(turn.items)
        ) {
          unsafe = true;
          return;
        }
        if (method === "turn/started" && !started && turn.status === "inProgress") {
          started = turn.id;
        } else if (
          method === "turn/completed" &&
          started === turn.id &&
          turn.status === "interrupted" &&
          turn.error == null
        ) {
          interrupted = turn.id;
        } else {
          unsafe = true;
        }
        return;
      }
      if (params.turnId === undefined && inertThreadNotifications.has(method)) return;
      // A mismatched scope cannot safely be assigned to another operation on
      // this sending connection. Fail closed rather than discard it as noise.
      if (
        !validId(params.turnId) ||
        (started && params.turnId !== started) ||
        (observedTurnId && params.turnId !== observedTurnId)
      ) {
        unsafe = true;
        return;
      }
      observedTurnId = params.turnId;
      // A retry is transport metadata, not a tool invocation. All other
      // notifications and the interrupted tail still require independent proof.
      if (
        method === "error" &&
        params.willRetry === true &&
        !params.item &&
        !params.turn &&
        Object.keys(params).every((key) =>
          ["threadId", "turnId", "willRetry", "error"].includes(key),
        )
      )
        return;
      if (method === "item/started" || method === "item/completed") {
        unsafe = !inertThreadItem(params.item);
      } else if (method === "rawResponseItem/completed") {
        unsafe = !inertResponseItem(params.item);
        sawRawUserMessage ||=
          !unsafe && params.item?.type === "message" && params.item.role === "user";
      } else {
        unsafe = !inertTurnNotifications.has(method);
      }
    },
    isInertInterrupted(turnId: string) {
      return !unsafe && sawRawUserMessage && started === turnId && interrupted === turnId;
    },
  };
}

function inertInterruptedTail(turns: unknown, sourceTurnId: string) {
  if (!Array.isArray(turns)) return false;
  const tail = record(turns.at(-1));
  return (
    tail?.id === sourceTurnId &&
    tail.status === "interrupted" &&
    tail.error == null &&
    tail.itemsView === "full" &&
    !turns.some(
      (turn: unknown, index) => index < turns.length - 1 && record(turn)?.id === sourceTurnId,
    ) &&
    inertItems(tail.items, true)
  );
}

export async function readRecoveryTail(
  cwd: string,
  binary: string | undefined,
  owner: AbortSignal,
  threadId: string,
  turnId: string,
): Promise<"inert" | "conflict" | "unverified"> {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(15_000)]);
  let server: Awaited<ReturnType<typeof openAppServer>> | undefined;
  try {
    server = await openAppServer({
      binary,
      workspace: cwd,
      signal,
      purpose: "thread-history",
      onNotification() {},
      onDisconnect() {},
    });
    const thread = (await server.request("thread/read", { threadId, includeTurns: true }))?.thread;
    const status = record(record(thread)?.status)?.type;
    const owned =
      thread?.id === threadId &&
      (status === "idle" || status === "notLoaded") &&
      thread.ephemeral === false &&
      (thread.archived === undefined || thread.archived === false) &&
      typeof thread.cwd === "string" &&
      isAbsolute(thread.cwd) &&
      (await realpath(thread.cwd)) === cwd;
    signal.throwIfAborted();
    if (!owned || !Array.isArray(thread.turns)) return "unverified";
    // A contradictory source can precede a newer tail. Missing evidence alone is retryable.
    if (
      thread.turns.some((value: unknown) => {
        const turn = record(value);
        return turn?.id === turnId && (turn.status === "completed" || turn.status === "failed");
      })
    )
      return "conflict";
    return inertInterruptedTail(thread.turns, turnId) ? "inert" : "unverified";
  } catch {
    // Do not expose raw engine errors or history contents to the renderer.
    return "unverified";
  } finally {
    void server?.close();
  }
}
