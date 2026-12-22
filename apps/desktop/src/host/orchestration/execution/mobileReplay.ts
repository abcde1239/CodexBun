import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";

/** Host-only evidence. Never add a conflict flag to the renderer or phone wire format. */
export const terminalConflict = Symbol("terminalConflict");

type MobileReplayOwner = {
  readonly requestId?: string;
  readonly mobileEvents?: DesktopConversationEvent[];
};

export function appendMobileReplay(
  active: MobileReplayOwner | undefined,
  message: DesktopConversationEvent,
): DesktopConversationEvent {
  const replay = active?.mobileEvents;
  if (!replay || active.requestId !== message.requestId || message.sideChat) return message;

  // Mobile submissions seed the replay with a mobileInput at sequence 0.
  const previous = replay.at(-1)!;
  const live = { ...message, mobileSequence: previous.mobileSequence! + 1 };
  const event = live.event;
  const prior = previous.event;
  if (
    (event.type === "delta" || event.type === "planDelta") &&
    prior.type === event.type &&
    prior.threadId === event.threadId &&
    prior.turnId === event.turnId &&
    prior.itemId === event.itemId &&
    ("phase" in prior ? prior.phase : undefined) === ("phase" in event ? event.phase : undefined)
  ) {
    replay[replay.length - 1] = { ...live, event: { ...event, text: prior.text + event.text } };
  } else if (
    event.type === "commandOutputDelta" &&
    prior.type === event.type &&
    event.itemId === prior.itemId &&
    event.turnId === prior.turnId &&
    event.threadId === prior.threadId
  ) {
    replay[replay.length - 1] = { ...live, event: { ...event, delta: prior.delta + event.delta } };
  } else replay.push(live);
  return live;
}
