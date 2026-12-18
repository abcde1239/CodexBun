import { realpath } from "node:fs/promises";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import type { CollabActivityEvent, ConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "019a0000-0000-7000-8000-000000000001";
const otherThreadId = "019a0000-0000-7000-8000-000000000002";
const turnId = "turn-1";
const wait = {
  type: "collabAgentToolCall",
  id: "wait-1",
  tool: "wait",
  status: "inProgress",
  senderThreadId: threadId,
  receiverThreadIds: [],
  prompt: "private prompt",
  model: "private model override",
  reasoningEffort: "high",
  agentsStates: {},
};
const failed = {
  ...wait,
  id: "failed-1",
  tool: "followupTask",
  status: "failed",
  receiverThreadIds: [otherThreadId],
  agentsStates: { [otherThreadId]: { status: "errored", message: "private failure detail" } },
};
const display = (
  itemId: string,
  tool: CollabActivityEvent["tool"],
  stage: CollabActivityEvent["stage"],
  status: CollabActivityEvent["status"],
): CollabActivityEvent => ({
  type: "collabActivity",
  threadId,
  turnId,
  itemId,
  tool,
  stage,
  status,
});

function snapshot(items: unknown[], status = "completed") {
  return readHistory(threadId, [{ id: turnId, status, items }])[0]?.events;
}

test("restores collab rows in transcript order and exports only typed display metadata", () => {
  const items = [
    { ...wait, status: "completed" },
    { type: "agentMessage", id: "reply", text: "After the wait" },
    failed,
    { ...wait, id: "unfinished" },
    { ...wait, id: "interrupted", tool: "sendMessage", status: "interrupted" },
    { ...wait, id: "unknown", status: "future-status" },
    { ...wait, id: "successful", tool: "sendInput", status: "completed" },
    { ...wait, id: "bad-tool", tool: "private label", status: "failed" },
    { ...wait, id: "wrong-sender", senderThreadId: otherThreadId },
    { ...wait, id: " " },
  ];
  expect(snapshot(items)).toEqual([
    display(wait.id, "wait", "completed", "completed"),
    { type: "message", threadId, turnId, itemId: "reply", text: "After the wait" },
    display(failed.id, "followupTask", "completed", "failed"),
    display("unfinished", "wait", "started", "inProgress"),
    display("interrupted", "sendMessage", "completed", "interrupted"),
    display("unknown", "wait", "completed", "unknown"),
  ]);
  expect(snapshot([wait], "interrupted")).toEqual([
    display(wait.id, "wait", "started", "inProgress"),
  ]);
});

test("projects early and active collab lifecycle snapshots only for the sending turn", async () => {
  const workspace = await realpath(".");
  const received: ConversationEvent[] = [];
  const ready = Promise.withResolvers<void>();
  let notify!: (packet: Packet) => void;
  const emit = (
    method: string,
    item: NonNullable<NonNullable<Packet["params"]>["item"]>,
    thread = threadId,
    turn = turnId,
  ) => notify({ method, params: { threadId: thread, turnId: turn, item } });
  vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
    if (!options.onNotification) throw new Error("Expected a notification listener");
    notify = options.onNotification;
    return {
      close: async () => {},
      request: async (method) => {
        if (method === "thread/start") return readOnlyReceipt(threadId, workspace);
        if (method !== "turn/start") throw new Error(`Unexpected request ${method}`);
        emit("item/completed", failed, threadId, "wrong-turn");
        emit("item/started", wait);
        return { turn: { id: turnId } };
      },
    };
  });

  const session = await openConversation({
    workspace,
    onEvent: (event) => {
      received.push(event);
      if (event.type === "turn") ready.resolve();
    },
  });
  try {
    const done = session.sendMessage("fixture");
    await ready.promise;
    const completed = { ...wait, status: "completed" };
    const unfinishedSnapshot = { ...wait, id: "missing-terminal" };
    emit("item/completed", completed, threadId, "wrong-turn");
    emit("item/completed", completed, otherThreadId);
    emit("item/completed", { ...completed, senderThreadId: otherThreadId });
    emit("item/collabAgentToolCall/progress", completed);
    emit("item/completed", completed);
    emit("item/completed", { ...unfinishedSnapshot, status: "not-reported" });
    emit("item/started", { ...failed, status: "inProgress" });
    emit("item/completed", failed);
    const child = {
      type: "subAgentActivity",
      kind: "completed",
      id: "child-result",
      agentThreadId: otherThreadId,
    };
    emit("item/started", child);
    emit("item/completed", child, threadId, "wrong-turn");
    emit("item/completed", child);
    expect(received.filter((e) => e.type === "subAgentCompleted")).toEqual([
      {
        type: "subAgentCompleted",
        threadId,
        turnId,
        itemId: "child-result",
        childThreadId: otherThreadId,
      },
    ]);
    notify({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
    await done;
    emit("item/completed", { ...failed, id: "after-turn" });

    const activity = received.filter((event) => event.type === "collabActivity");
    const restored = snapshot([
      completed,
      { ...unfinishedSnapshot, status: "not-reported" },
      failed,
    ]);
    expect(activity).toEqual([
      display(wait.id, "wait", "started", "inProgress"),
      display(wait.id, "wait", "completed", "completed"),
      display(unfinishedSnapshot.id, "wait", "completed", "unknown"),
      display(failed.id, "followupTask", "completed", "failed"),
    ]);
    expect(activity.slice(1)).toEqual(restored);
  } finally {
    await session.close();
  }
});

test("bounds pre-receipt collab storms while keeping admitted outcomes in transcript order", async () => {
  const workspace = await realpath(".");
  const received: ConversationEvent[] = [];
  vi.mocked(openAppServer).mockImplementationOnce(async ({ onNotification }) => {
    if (!onNotification) throw new Error("Expected a notification listener");
    const emit = (
      stage: "started" | "completed",
      item: NonNullable<NonNullable<Packet["params"]>["item"]>,
      turn = turnId,
    ) => onNotification({ method: `item/${stage}`, params: { threadId, turnId: turn, item } });
    return {
      close: async () => {},
      request: async (method) => {
        if (method === "thread/start") return readOnlyReceipt(threadId, workspace);
        if (method !== "turn/start") throw new Error(`Unexpected request ${method}`);
        const oversized = "x".repeat(1024);
        for (let i = 0; i < 256; i++) {
          emit("started", { ...wait, id: `${oversized}-${i}` });
          emit("started", wait, `${oversized}-${i}`);
        }
        emit("completed", { ...wait, status: "completed" }, "wrong-turn");
        emit("started", wait);
        emit("completed", { type: "agentMessage", id: "reply", text: "Waiting for a result" });
        emit("completed", { ...wait, status: "failed" });
        emit("completed", {
          ...wait,
          id: "spawn",
          tool: "spawnAgent",
          status: "completed",
          receiverThreadIds: [otherThreadId],
        });
        const pending = { ...wait, id: "still-waiting" };
        const upgrade = { ...wait, id: "unknown-first" };
        emit("started", pending);
        emit("completed", { ...upgrade, status: "unrecognized" });
        for (let i = 0; i < 600; i++) {
          emit("started", wait);
          emit("completed", { ...wait, status: i % 2 ? "inProgress" : "completed" });
          emit("started", { ...wait, id: `flood-${i}` });
        }
        emit("completed", { ...pending, status: "completed" });
        emit("completed", { ...upgrade, status: "interrupted" });
        onNotification({
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "completed" } },
        });
        return { turn: { id: turnId } };
      },
    };
  });

  const session = await openConversation({ workspace, onEvent: (event) => received.push(event) });
  try {
    await session.sendMessage("fixture");
    const floodRows = received.filter(
      (event) => event.type === "collabActivity" && event.itemId.startsWith("flood-"),
    );
    // Four admitted identities occupy slots: the other turn, wait, pending and upgrade.
    expect(floodRows).toHaveLength(124);
    expect(floodRows[0]).toEqual(display("flood-0", "wait", "started", "inProgress"));
    const ordinary = received.filter(
      (event) => !(event.type === "collabActivity" && event.itemId.startsWith("flood-")),
    );
    expect(ordinary).toEqual([
      { type: "thread", threadId },
      { type: "turn", threadId, turnId },
      display(wait.id, "wait", "started", "inProgress"),
      { type: "message", threadId, turnId, itemId: "reply", text: "Waiting for a result" },
      display(wait.id, "wait", "completed", "failed"),
      { type: "childThreadsCreated", threadId, turnId, childThreadIds: [otherThreadId] },
      display("still-waiting", "wait", "started", "inProgress"),
      display("unknown-first", "wait", "completed", "interrupted"),
      display("still-waiting", "wait", "completed", "completed"),
      { type: "completed", threadId, turnId },
    ]);
  } finally {
    await session.close();
  }
});
