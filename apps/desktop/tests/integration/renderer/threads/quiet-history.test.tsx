// @vitest-environment jsdom
import { act, useReducer } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { DelayedSyncHint } from "@renderer/features/threads/components/messages/DelayedSyncHint";
import { useThreadHistory } from "@renderer/features/threads/hooks/useThreadHistory";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";
import { getConversationHistory } from "@renderer/services/conversations/conversation";
import { subscribeConversation } from "@renderer/services/platform/electrobun";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation";
vi.mock("@renderer/services/conversations/conversation", () => ({
  getConversationHistory: vi.fn(),
}));
vi.mock("@renderer/services/platform/electrobun", () => ({
  subscribeConversation: vi.fn(() => () => {}),
}));
const load = vi.mocked(getConversationHistory);
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
function Probe({ path, lost = false }: { path: string; lost?: boolean }) {
  const [state, dispatch] = useReducer(chatReducer, path, (p) => {
    const fresh = initialChatState(p);
    if (!lost) return fresh;
    const ready = chatReducer(fresh, {
      type: "historyLoaded",
      workspacePath: p,
      attempt: 0,
      turns: [],
      threadId: "t",
    });
    const submitted = chatReducer(
      { ...ready, draft: "original" },
      { type: "submit", threadId: "t", requestId: "r" },
    );
    const started = chatReducer(submitted, {
      type: "receive",
      message: {
        workspacePath: p,
        requestId: "r",
        event: { type: "turn", threadId: "t", turnId: "turn" },
      },
    });
    const newer = chatReducer(started, { type: "edit", text: "new draft" });
    return chatReducer(newer, {
      type: "receive",
      message: {
        workspacePath: p,
        requestId: "r",
        event: { type: "error", recoveryStatus: "unknown", message: "outcome unknown" },
      },
    });
  });
  const last = state.turns.at(-1);
  const manual = useThreadHistory(
    path,
    state.history,
    true,
    false,
    dispatch,
    last?.recoveryStatus === "unknown" ? last.requestId : undefined,
  );
  return (
    <>
      {state.history.status === "loading" && <DelayedSyncHint>slow</DelayedSyncHint>}
      {state.history.status === "failed" && "action required"}
      {state.history.status === "ready" && "ready"}
      {manual && last?.recoveryStatus && "check again"}
      {state.draft}
      {state.turns.map((t) => t.prompt).join(" ")}
      {last?.items.map((item) => (item.kind === "reply" ? item.text : "")).join("")}
      {last?.followUps?.map((input) => input.prompt).join(" ")}
    </>
  );
}
const render = (p: string, lost = false) =>
  act(async () => root.render(<Probe key={p} path={p} lost={lost} />));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  load.mockReset();
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
test("joins a live phone snapshot to events received during hydration once", async () => {
  const result = Promise.withResolvers<RestoredTurn[]>();
  const message = (mobileSequence: number, event: DesktopConversationEvent["event"]) => ({
    workspacePath: "A",
    requestId: "phone",
    mobileSequence,
    event,
  });
  const target = { threadId: "t", turnId: "turn" };
  const first = message(2, { ...target, type: "delta", itemId: "reply", text: "first" });
  load.mockImplementation(async (_path, _model, thread, replay) => {
    thread?.("t");
    replay?.([
      message(0, { type: "mobileInput", threadId: "t", text: "question" }),
      message(1, { ...target, type: "turn" }),
      first,
    ]);
    return result.promise;
  });
  await render("A");
  const incoming = vi.mocked(subscribeConversation).mock.calls.at(-1)![0];
  incoming(first);
  incoming(message(3, { ...target, type: "delta", itemId: "reply", text: " second" }));
  incoming(message(4, { ...target, type: "mobileSteer", text: "instruction", id: "control" }));
  await act(async () => result.resolve([]));
  expect(host.textContent).toBe("readyquestionfirst secondinstruction");
});
test("a short transport failure recovers silently; slow reads announce only after the delay", async () => {
  const result = Promise.withResolvers<RestoredTurn[]>();
  load.mockRejectedValueOnce(new Error("RPC timeout")).mockReturnValueOnce(result.promise);
  await render("A");
  expect(host.textContent).toBe("");
  await advance(300);
  expect(load).toHaveBeenCalledTimes(2);
  await advance(899);
  expect(host.textContent).toBe("");
  await advance(1);
  expect(host.textContent).toBe("slow");
  await act(async () => result.resolve([]));
  expect(host.textContent).toBe("ready");
});
test("does not retry after navigation or replace a real failure with empty history", async () => {
  load
    .mockRejectedValueOnce(new Error("disconnected"))
    .mockRejectedValueOnce(new Error("Invalid saved thread history"));
  await render("A");
  await render("B");
  await advance(2000);
  expect(load.mock.calls.map((c) => c[0])).toEqual(["A", "B"]);
  expect(host.textContent).toBe("action required");
});
test("a second transport failure offers recovery, with no polling", async () => {
  load.mockRejectedValue(new Error("RPC timeout"));
  await render("A");
  await advance(300);
  await advance(10000);
  expect(load).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("action required");
});
test.each([false, true])(
  "one automatic read preserves the draft without looping (matching unknown row: %s)",
  async (match) => {
    load.mockImplementation(async (_p, _m, scope) => {
      scope?.("t");
      return match
        ? [{ threadId: "t", turnId: "turn", prompt: "original", status: "unknown", events: [] }]
        : [];
    });
    await render("A", true);
    expect(host.textContent).not.toContain("check again");
    await advance(350);
    await advance(30000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("check again");
    expect(host.textContent).toContain("new draft");
    expect(host.textContent).toContain("original");
  },
);
