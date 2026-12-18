import { it, expect } from "vite-plus/test";
import { initialChatState, chatReducer } from "@renderer/features/threads/state/chatState.ts";
it("shows an accepted phone prompt once without borrowing or overwriting the desktop draft", () => {
  const message = {
    requestId: "phone-input",
    workspacePath: "project",
    event: { type: "mobileInput" as const, threadId: "a", text: "phone" },
  };
  const start = {
    ...initialChatState("project"),
    history: { status: "ready" as const, threadId: "a" },
    draft: "desktop",
  };
  const blank = { ...start, history: { status: "ready" as const } };
  expect(chatReducer(blank, { type: "receive", message })).toBe(blank);
  const shown = chatReducer(start, { type: "receive", message });
  expect(shown.turns.at(-1)?.prompt).toBe("phone");
  expect(chatReducer(shown, { type: "receive", message })).toBe(shown);
  const end = chatReducer(shown, {
    type: "receive",
    message: { ...message, event: { type: "error", message: "failed" } },
  });
  expect(end.draft).toBe("desktop");
  expect(end.turns.at(-1)?.status).toBe("failed");
});
