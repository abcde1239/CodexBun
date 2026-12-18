import { expect, it } from "vite-plus/test";
import { initialChatState, chatReducer } from "@renderer/features/threads/state/chatState";
it("prepends unique turns without replacing live state or accepting an obsolete page", () => {
  const turn = (turnId: string) => ({
    turnId,
    threadId: "a",
    prompt: turnId,
    status: "completed" as const,
    events: [],
  });
  const state = chatReducer(
    { ...initialChatState("root"), draft: "keep" },
    {
      type: "historyLoaded",
      attempt: 0,
      workspacePath: "root",
      turns: [{ ...turn("3"), historyBefore: "cursor" }],
    },
  );
  const action = {
    type: "prependHistory" as const,
    workspacePath: "root",
    threadId: "a",
    before: "cursor",
    turns: [turn("1"), turn("2"), turn("3")],
  };
  expect(chatReducer(state, { ...action, threadId: "b" })).toBe(state);
  const next = chatReducer(state, action);
  expect(next.draft).toBe("keep");
  expect(next.turns.map((t) => t.turnId)).toEqual(["1", "2", "3"]);
  expect(chatReducer(next, action)).toBe(next);
});
