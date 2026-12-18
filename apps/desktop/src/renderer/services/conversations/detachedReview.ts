import type { DetachedReviewRequest } from "@shared/composer/composerModel";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation";
import { getDesktopRpc, isDesktop } from "../platform/electrobun";

export async function startDetachedReview(input: DetachedReviewRequest) {
  if (!isDesktop) throw new Error("请在 CodexBun 桌面窗口中启动独立审查。");
  return (await getDesktopRpc()).request.startDetachedReview(input, { maxRequestTime: 65_000 });
}

export type DetachedReviewUpdate = { turn: RestoredTurn; live: boolean; error?: string };

function isReviewSnapshot(value: unknown): value is RestoredTurn {
  return Boolean(
    value &&
    typeof value === "object" &&
    "liveReviewRequestId" in value &&
    typeof value.liveReviewRequestId === "string" &&
    "threadId" in value &&
    typeof value.threadId === "string" &&
    "turnId" in value &&
    typeof value.turnId === "string" &&
    "prompt" in value &&
    typeof value.prompt === "string" &&
    "status" in value &&
    (value.status === "unknown" ||
      value.status === "completed" ||
      value.status === "interrupted") &&
    "events" in value &&
    Array.isArray(value.events),
  );
}

export function readDetachedReviewUpdate(message: DesktopConversationEvent) {
  if (!("detachedReview" in message)) return;
  const { detachedReview: turn } = message;
  if (!isReviewSnapshot(turn) || turn.liveReviewRequestId !== message.requestId) return;
  if (message.event.type === "error")
    return { turn, live: false, error: message.event.message } satisfies DetachedReviewUpdate;
  if (
    !("turnId" in message.event) ||
    message.event.threadId !== turn.threadId ||
    message.event.turnId !== turn.turnId
  )
    return;
  return { turn, live: turn.status === "unknown" } satisfies DetachedReviewUpdate;
}
