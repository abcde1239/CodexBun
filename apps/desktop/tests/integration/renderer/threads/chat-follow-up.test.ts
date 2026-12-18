import { describe, expect, it } from "vite-plus/test";
import type { DesktopConversationEvent, InterruptTurn } from "@shared/conversation/conversation.ts";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";

const origin = {
  workspacePath: "project",
  requestId: "first",
  threadId: "thread",
  turnId: "turn-1",
};
const input = {
  id: "next",
  prompt: "follow-up",
  imageCount: 1,
  imageAttachments: [{ index: 0, name: "queued.png", url: "data:image/png;base64,iVBORw0KGgo=" }],
};

type State = ReturnType<typeof initialChatState>;
function receive(
  state: State,
  event: DesktopConversationEvent["event"],
  requestId = origin.requestId,
) {
  return chatReducer(state, {
    type: "receive",
    message: { workspacePath: origin.workspacePath, requestId, event },
  });
}

function active() {
  let state = initialChatState(origin.workspacePath);
  state = chatReducer(state, {
    type: "historyLoaded",
    workspacePath: origin.workspacePath,
    attempt: 0,
    turns: [],
  });
  state = chatReducer(state, { type: "edit", text: "first prompt" });
  state = chatReducer(state, { type: "submit", requestId: origin.requestId });
  state = receive(state, { type: "turn", threadId: origin.threadId, turnId: origin.turnId });
  return chatReducer(state, { type: "edit", text: input.prompt });
}

function deliver(state: State, after: InterruptTurn = origin) {
  return receive(state, { type: "queuedMessageStarting", origin, after }, input.id);
}

describe("main chat follow-up state", () => {
  it("does not turn queued input into a transcript turn before successful, exactly scoped delivery", () => {
    let state = chatReducer(active(), { type: "queueDraft", entry: { ...input, origin } });
    expect(deliver(state)).toBe(state);
    state = receive(state, { type: "completed", threadId: origin.threadId, turnId: origin.turnId });
    expect(deliver(state, { ...origin, requestId: "stale" })).toBe(state);
    expect(deliver(state, { ...origin, workspacePath: "another-project" })).toBe(state);
    expect(
      deliver(chatReducer(state, { type: "removeQueuedDraft", id: input.id })).turns,
    ).toHaveLength(1);
    const delivered = deliver(state);
    expect(delivered.queue).toEqual([]);
    expect(delivered.turns.at(-1)).toMatchObject({
      requestId: input.id,
      status: "pending",
      prompt: input.prompt,
      imageCount: 1,
      imageAttachments: input.imageAttachments,
    });
    const edited = chatReducer(delivered, { type: "edit", text: "new draft" });
    const accepted = chatReducer(edited, { type: "acceptInput", revision: state.draftRevision });
    expect(accepted.draft).toBe("new draft");
    expect(deliver(accepted)).toBe(accepted);
  });

  it("never converts an abandoned entry to a turn", () => {
    let state = chatReducer(active(), { type: "queueDraft", entry: { ...input, origin } });
    state = receive(state, {
      type: "interrupted",
      threadId: origin.threadId,
      turnId: origin.turnId,
    });
    state = receive(state, { type: "queuedMessageAbandoned", origin }, input.id);
    expect(state.queue[0]).toMatchObject({ id: input.id, abandoned: true });
    expect(deliver(state)).toBe(state);
  });

  it("records an acknowledged steer on the original turn without opening a new turn or replacing later edits", () => {
    const base = active();
    let state = receive(base, {
      type: "completed",
      threadId: origin.threadId,
      turnId: origin.turnId,
    });
    state = chatReducer(state, { type: "edit", text: "another draft" });
    const action = {
      type: "acceptInput",
      revision: base.draftRevision,
      steer: { target: origin, input },
    } as const;
    expect(
      chatReducer(state, { ...action, steer: { target: { ...origin, turnId: "other" }, input } }),
    ).toBe(state);
    const accepted = chatReducer(state, action);
    expect(accepted.turns).toHaveLength(1);
    expect(accepted.turns[0]?.followUps).toEqual([{ ...input, activityIndex: 0 }]);
    expect(accepted.draft).toBe("another draft");
    expect(chatReducer(accepted, action)).toBe(accepted);
  });
});
