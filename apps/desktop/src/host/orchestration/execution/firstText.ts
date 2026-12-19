import type { ConversationEvent } from "@shared/conversation/conversation.ts";

const nonWhitespace = /\S/u;

// The caller owns event correlation and consumes the start after the first eligible event.
export function firstTextElapsed(
  start: number | undefined,
  event: ConversationEvent,
): number | undefined {
  if (
    start === undefined ||
    (event.type !== "delta" && event.type !== "message") ||
    !nonWhitespace.test(event.text)
  )
    return;
  return performance.now() - start;
}
