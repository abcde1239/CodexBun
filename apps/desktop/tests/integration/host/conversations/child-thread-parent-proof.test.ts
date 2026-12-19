import { realpathSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import type { Packet } from "@host/codex/client/appServer.ts";
import { inspectChildTasks, interruptChildTask } from "@host/codex/threads/childThreadStatus.ts";

const workspace = realpathSync(".");
const parentThreadId = "019a0000-0000-7000-8000-000000000001";
const childThreadId = "019a0000-0000-7000-8000-000000000002";
const pair = { workspace, parentThreadId, childThreadId };
const childTurnId = "child-turn";
const spawn = {
  id: "spawn-item",
  type: "collabAgentToolCall",
  tool: "spawnAgent",
  status: "completed",
  senderThreadId: parentThreadId,
  receiverThreadIds: [childThreadId],
};
const legacyTurn = { id: "parent-turn", items: [spawn] };
const fullV2Turn = {
  id: legacyTurn.id,
  itemsView: "full",
  items: [
    { id: "started", type: "subAgentActivity", kind: "started", agentThreadId: childThreadId },
  ],
};
const duplicate = { id: legacyTurn.id, items: [] };

function parentProofRequest(turns: unknown[]) {
  const scope = { cwd: workspace, ephemeral: false };
  const child = {
    ...scope,
    id: childThreadId,
    parentThreadId,
    attachedToThreadId: null,
    source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId } } },
    status: { type: "active", activeFlags: [] },
    turns: [{ id: childTurnId, status: "inProgress" }],
  };
  return vi.fn(
    async (method: string, params: object, _signal?: AbortSignal): Promise<Packet["result"]> => {
      if (method === "thread/read" && "threadId" in params) {
        expect(params).toHaveProperty("includeTurns", true);
        if (params.threadId === parentThreadId)
          return { thread: { ...scope, id: parentThreadId, turns } };
        if (params.threadId === childThreadId) return { thread: child };
      }
      if (method === "thread/list") return { data: [child] };
      if (method === "turn/interrupt") return {};
      throw new Error(`Unexpected request ${method}`);
    },
  );
}

test.each([
  { label: "a summary V1 turn", turns: [{ ...legacyTurn, itemsView: "summary" }] },
  { label: "a duplicate V1 turn ID", turns: [legacyTurn, duplicate] },
  { label: "a duplicate V2 turn ID", turns: [fullV2Turn, duplicate] },
])("rejects $label as parent proof without dispatching an interrupt", async ({ turns }) => {
  const request = parentProofRequest(turns);
  const signal = new AbortController().signal;
  const assertCurrent = vi.fn();
  const tasks = await inspectChildTasks(
    request,
    workspace,
    parentThreadId,
    [childThreadId],
    signal,
    true,
  );
  const interrupted = await interruptChildTask(request, pair, childTurnId, signal, assertCurrent);

  expect({ tasks, interrupted, methods: request.mock.calls.map(([method]) => method) }).toEqual({
    tasks: [],
    interrupted: false,
    methods: ["thread/read", "thread/read"],
  });
  expect(assertCurrent).not.toHaveBeenCalled();
});

test("accepts a unique legacy parent turn with no itemsView and interrupts the verified child", async () => {
  const request = parentProofRequest([legacyTurn]);
  const signal = new AbortController().signal;
  const assertCurrent = vi.fn();

  expect(await interruptChildTask(request, pair, childTurnId, signal, assertCurrent)).toBe(true);
  expect(assertCurrent).toHaveBeenCalledOnce();
  expect(request).toHaveBeenLastCalledWith(
    "turn/interrupt",
    { threadId: childThreadId, turnId: childTurnId },
    signal,
  );
});
