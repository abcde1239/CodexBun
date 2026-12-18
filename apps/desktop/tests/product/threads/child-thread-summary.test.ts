import { realpath } from "node:fs/promises";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";
import type { ConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const parent = "019a0000-0000-7000-8000-000000000001";
const child = "019a0000-0000-7000-8000-000000000002";
const sibling = "019a0000-0000-7000-8000-000000000003";
const turnId = "turn-1";
const spawn = {
  type: "collabAgentToolCall",
  id: "spawn-1",
  tool: "spawnAgent",
  status: "completed",
  senderThreadId: parent,
  receiverThreadIds: [child, child.toUpperCase(), parent],
  prompt: "not for display",
  agentsStates: { [sibling]: { message: "secret" } },
  model: "private-model",
};
const expected = { type: "childThreadsCreated", threadId: parent, turnId, childThreadIds: [child] };
const restore = (turns: RestoredTurn[]) =>
  chatReducer(initialChatState("project"), {
    type: "historyLoaded",
    workspacePath: "project",
    attempt: 0,
    turns,
  });

test("only explicit UUID receivers of completed parent spawns are restored; payload is not a source", () => {
  const rejected = [
    { tool: "sendInput" },
    { tool: "wait" },
    { tool: "resumeAgent" },
    { tool: "closeAgent" },
    { status: "inProgress" },
    { status: "failed" },
    { status: "interrupted" },
    { senderThreadId: child },
    { receiverThreadIds: undefined },
    { receiverThreadIds: child },
    {
      receiverThreadIds: [parent, "not an ID", null, `https://example.org/${child}`, `${child}\n`],
    },
  ];
  const history = readHistory(parent, [
    {
      id: turnId,
      status: "completed",
      items: rejected.map((patch, i) => ({ ...spawn, ...patch, id: `bad-${i}` })),
    },
    { id: "turn-2", status: "completed", items: [spawn] },
  ]);
  expect(history[0]?.events.filter((event) => event.type === "childThreadsCreated")).toEqual([]);
  expect(history[1]?.events).toEqual([{ ...expected, turnId: "turn-2" }]);
  const turns = restore(history).turns;
  expect(turns[0]).not.toHaveProperty("childThreadIds");
  expect(turns[1]?.childThreadIds).toEqual([child]);
  expect(turns[1]?.items).toEqual([]);
});

test("early and live notifications match restored relationships without a timeline item or an action", async () => {
  const workspace = await realpath(".");
  const received: ConversationEvent[] = [];
  const ready = Promise.withResolvers<void>();
  let notify!: (packet: Packet) => void;
  const emit = (method: string, item: typeof spawn, thread = parent, turn = turnId) =>
    notify({ method, params: { threadId: thread, turnId: turn, item } });
  vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
    if (!options.onNotification) throw new Error("Expected a notification listener");
    notify = options.onNotification;
    return {
      close: async () => {},
      request: async (method) => {
        if (method === "thread/start") return readOnlyReceipt(parent, workspace);
        if (method !== "turn/start") throw new Error(`Unexpected request ${method}`);
        emit("item/completed", spawn, parent, "wrong-turn");
        emit("item/started", { ...spawn, receiverThreadIds: [sibling] });
        emit("item/completed", spawn);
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
    const second = { ...spawn, id: "spawn-2", receiverThreadIds: [sibling, child] };
    emit("item/completed", spawn, child);
    emit("item/completed", { ...spawn, senderThreadId: child });
    emit("item/completed", second, parent, "wrong-turn");
    emit("item/completed", second);
    notify({
      method: "turn/completed",
      params: { threadId: parent, turn: { id: turnId, status: "completed" } },
    });
    await done;
    emit("item/completed", second);
    const history = readHistory(parent, [
      { id: turnId, status: "completed", items: [spawn, second] },
    ]);
    expect(received.filter((event) => event.type === "childThreadsCreated")).toEqual([
      expected,
      { ...expected, childThreadIds: [sibling, child] },
    ]);
    expect(history[0]?.events).toEqual(
      received.filter((event) => event.type === "childThreadsCreated"),
    );
    let state = chatReducer(restore([]), { type: "edit", text: "fixture" });
    state = chatReducer(state, { type: "submit", requestId: "request" });
    for (const event of received)
      state = chatReducer(state, {
        type: "receive",
        message: { event, requestId: "request", workspacePath: "project" },
      });
    for (const turn of [state.turns[0], restore(history).turns[0]]) {
      expect(turn?.childThreadIds).toEqual([child, sibling]);
      expect(turn?.items).toEqual([]);
    }
  } finally {
    await session.close();
  }
});

const v2Spawn = {
  type: "subAgentActivity",
  id: "v2-spawn",
  kind: "started",
  agentThreadId: child,
  agentPath: "/root/fixture",
  taskName: "not for display",
};

test("V2 live and restored Summary show only typed started children, never result activity", async () => {
  const workspace = await realpath(".");
  const received: ConversationEvent[] = [];
  const ready = Promise.withResolvers<void>();
  let notify!: (packet: Packet) => void;
  const emit = (method: string, item: typeof v2Spawn, thread = parent, turn = turnId) =>
    notify({ method, params: { threadId: thread, turnId: turn, item } });
  const result = { ...v2Spawn, id: "", kind: "completed", agentThreadId: sibling };
  vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
    notify = options.onNotification;
    return {
      close: async () => {},
      request: async (method) => {
        if (method === "thread/start") return readOnlyReceipt(parent, workspace);
        if (method !== "turn/start") throw new Error(`Unexpected request ${method}`);
        emit("item/completed", { ...v2Spawn, agentThreadId: sibling }, parent, "wrong-turn");
        emit("item/started", { ...v2Spawn, agentThreadId: sibling });
        emit("item/completed", v2Spawn);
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
    const second = { ...v2Spawn, id: "v2-second", agentThreadId: sibling };
    emit("item/completed", second, child);
    emit("item/completed", second, parent, "wrong-turn");
    emit("item/completed", result);
    expect(received.filter((event) => event.type === "childThreadsCreated")).toEqual([expected]);
    emit("item/completed", second);
    notify({
      method: "turn/completed",
      params: { threadId: parent, turn: { id: turnId, status: "completed" } },
    });
    await done;
    const history = readHistory(parent, [
      { id: turnId, status: "completed", items: [v2Spawn, result, second] },
    ]);
    expect(history[0]?.events).toEqual([expected, { ...expected, childThreadIds: [sibling] }]);
    expect(received.filter((event) => event.type === "childThreadsCreated")).toEqual(
      history[0]?.events,
    );
    expect(restore(history).turns[0]).toMatchObject({
      childThreadIds: [child, sibling],
      items: [],
    });
  } finally {
    await session.close();
  }
});
