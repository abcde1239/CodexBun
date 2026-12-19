import { expect, test } from "vite-plus/test";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { appendMobileReplay } from "@host/orchestration/execution/mobileReplay.ts";

const requestId = "mobile-request";
const threadId = "thread";
const item = { threadId, turnId: "turn", itemId: "item" };

function message(event: DesktopConversationEvent["event"]): DesktopConversationEvent {
  return { workspacePath: "/workspace", requestId, event };
}

function seedReplay() {
  const mobileEvents: DesktopConversationEvent[] = [
    { ...message({ type: "mobileInput", threadId, text: "prompt" }), mobileSequence: 0 },
  ];
  return { requestId, mobileEvents };
}

test("leaves other requests, side chats, and submissions without replay untouched", () => {
  const active = seedReplay();
  const seed = active.mobileEvents[0];
  const own = message({ type: "delta", ...item, text: "hello" });
  const other = { ...own, requestId: "other-request" };
  const sideChat = { ...own, sideChat: true as const };

  expect(appendMobileReplay(undefined, own)).toBe(own);
  expect(appendMobileReplay({ requestId }, own)).toBe(own);
  expect(appendMobileReplay(active, other)).toBe(other);
  expect(appendMobileReplay(active, sideChat)).toBe(sideChat);
  expect(active.mobileEvents).toEqual([seed]);
  expect(appendMobileReplay(active, own).mobileSequence).toBe(1);
});

test.each(["delta", "planDelta", "commandOutputDelta"] as const)(
  "coalesces adjacent %s entries in place and returns the unmerged live payload",
  (type) => {
    const active = seedReplay();
    const replay = active.mobileEvents;
    const seed = replay[0];
    const chunk = (text: string) =>
      message(
        type === "commandOutputDelta" ? { type, ...item, delta: text } : { type, ...item, text },
      );
    const first = chunk("one");
    const second = chunk("two");
    const third = chunk("three");

    const liveFirst = appendMobileReplay(active, first);
    expect(replay[1]).toBe(liveFirst);
    expect(liveFirst).toEqual({ ...first, mobileSequence: 1 });
    const liveSecond = appendMobileReplay(active, second);
    expect(liveSecond).toEqual({ ...second, mobileSequence: 2 });
    expect(liveSecond.event).toBe(second.event);
    const liveThird = appendMobileReplay(active, third);
    expect(liveThird).toEqual({ ...third, mobileSequence: 3 });
    expect(replay).toEqual([seed, { ...chunk("onetwothree"), mobileSequence: 3 }]);
    expect(liveFirst).toEqual({ ...chunk("one"), mobileSequence: 1 });
    expect(liveSecond).toEqual({ ...chunk("two"), mobileSequence: 2 });
    expect(third).not.toHaveProperty("mobileSequence");
  },
);

test.each([
  ["thread", { threadId: "another-thread" }],
  ["turn", { turnId: "another-turn" }],
  ["item", { itemId: "another-item" }],
  ["phase", { phase: "final_answer" as const }],
])("keeps deltas from a different %s in a separate replay entry", (_, boundary) => {
  const active = seedReplay();
  const first = appendMobileReplay(active, message({ type: "delta", ...item, text: "one" }));
  const second = appendMobileReplay(
    active,
    message({ type: "delta", ...item, ...boundary, text: "two" }),
  );

  expect(active.mobileEvents.slice(1)).toEqual([first, second]);
  expect(second.mobileSequence).toBe(2);
});

test("does not merge across event types or intervening events and preserves optional timing", () => {
  const active = seedReplay();
  const events = [
    message({ type: "turn", threadId, turnId: item.turnId, startedAtMs: 123 }),
    message({ type: "delta", ...item, text: "one" }),
    message({ type: "planDelta", ...item, text: "plan" }),
    message({ type: "delta", ...item, text: "two" }),
    message({ type: "completed", threadId, turnId: item.turnId }),
  ];

  const live = events.map((event) => appendMobileReplay(active, event));

  expect(live).toEqual(events.map((event, index) => ({ ...event, mobileSequence: index + 1 })));
  expect(active.mobileEvents.slice(1)).toEqual(live);
  expect(live[0]?.event).toBe(events[0]?.event);
  expect(live.at(-1)?.event).not.toHaveProperty("durationMs");
});
