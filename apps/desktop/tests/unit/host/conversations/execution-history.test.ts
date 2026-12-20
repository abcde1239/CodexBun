import { expect, test } from "vite-plus/test";
import { readHistory, readHistoryChildCompletion } from "@host/codex/threads/history.ts";
import {
  createExecutionHistory,
  readHistoryExecution,
} from "@host/orchestration/execution/executionHistory.ts";
import {
  emitExecutionObservation,
  type ExecutionObservation,
} from "@host/orchestration/execution/observation.ts";
import type { ExecutionRecordSource } from "@host/orchestration/execution/executionRecord.ts";
import type { ConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";

const scope = { threadId: "thread", turnId: "turn" };
const timeline = { ...scope, itemId: "item" };
const workspacePath = "project";
function loaded(turn: Partial<RestoredTurn> = {}): RestoredTurn {
  return { ...scope, status: "unknown", prompt: "not retained", events: [], ...turn };
}
function live(
  requestId: string,
  facts: Partial<ExecutionRecordSource> = {},
): ExecutionRecordSource {
  return {
    origin: "mobile",
    workspace: { path: workspacePath },
    requestId,
    conversation: { threadId: scope.threadId },
    turnId: scope.turnId,
    terminal: "completed",
    durationMs: 16,
    firstTextMs: 4,
    links: { queueId: requestId, editedFromTurnId: "edited", continuesTurnId: "continued" },
    ...facts,
  };
}

test("an identity collision cannot be relinked by a loaded page or third receipt", () => {
  const cache = createExecutionHistory(readHistoryChildCompletion);
  const read = () => cache.read(workspacePath, scope.threadId, scope.turnId);
  cache.project(workspacePath, scope.threadId, [loaded()]);
  cache.remember(live("a"));
  cache.remember(live("a", { durationMs: 32 }));
  expect(read()).toMatchObject({
    host: { origin: "mobile", requestId: "a" },
    turn: { durationMs: 16 },
  });
  cache.remember(live("b", { origin: "desktop" }));
  const unlinked = {
    threadId: scope.threadId,
    turn: { id: scope.turnId, durationMs: null, items: [] },
    host: { workspacePath, unconfirmed: "conflict" },
  };
  expect(read()).toStrictEqual(unlinked);
  expect(cache.read(workspacePath, scope.threadId, scope.turnId, live("c"))).toStrictEqual(
    unlinked,
  );
  const raw = [loaded({ status: "interrupted" })];
  expect(cache.project(workspacePath, scope.threadId, raw)).toBe(raw);
  for (const requestId of ["a", "b", "c"]) {
    cache.remember(live(requestId, { recoveredTerminal: "completed" }));
    expect(read()).toStrictEqual(unlinked);
  }
  cache.remember(live("c", { conversation: { threadId: "another-thread" } }));
  expect(read()).toStrictEqual(unlinked);
  expect(cache.read(workspacePath, "another-thread", scope.turnId)?.host.requestId).toBe("c");
  expect(cache.read("another-workspace", scope.threadId, scope.turnId)).toBeUndefined();
});

test("rebuilds only matched stable history references without keeping payloads or inventing a request", () => {
  const requested = {
    ...timeline,
    type: "fileApprovalRequested",
    approvalKey: "approval",
    reason: "not retained",
    changes: [{ operation: "add", path: "not retained", diff: "not retained" }],
  } as const;
  const childClosed = {
    ...scope,
    itemId: "child-result",
    type: "subAgentCompleted",
    childThreadId: "child",
  } as const;
  const tool = {
    ...timeline,
    type: "mcpToolCall",
    stage: "completed",
    server: "not retained",
    tool: "not retained",
    status: "failed",
    detail: { result: "not retained" },
  } as const;
  const events: ConversationEvent[] = [
    childClosed,
    { ...childClosed, childThreadId: "unbound" },
    { ...tool, itemId: "wrong-turn", turnId: "other" },
    { ...tool, itemId: "wrong-thread", threadId: "other" },
    { ...requested, changes: [...requested.changes] },
    { ...timeline, type: "fileApprovalClosed", approvalKey: "approval" },
    { ...requested, changes: [...requested.changes] },
    tool,
    tool,
    { ...scope, type: "childThreadsCreated", childThreadIds: ["child", "child", "unresolved"] },
    childClosed,
    childClosed,
  ];
  expect(
    readHistoryExecution(
      workspacePath,
      loaded({ events, durationMs: 900 }),
      readHistoryChildCompletion,
    ),
  ).toStrictEqual({
    threadId: scope.threadId,
    turn: {
      id: scope.turnId,
      durationMs: null,
      items: [
        { type: "mcpToolCall", id: "item", status: "failed" },
        { type: "subAgentActivity", id: "child-result" },
      ],
    },
    host: {
      workspacePath,
      unconfirmed: "unknown",
      references: [
        { kind: "approval", id: "approval", itemId: "item", status: "closed" },
        { kind: "child", id: "child", status: "closed", itemId: "child-result" },
        { kind: "child", id: "unresolved", status: "unknown" },
      ],
    },
  });
});

test("only fills a missing display duration from the exact turn and bounds loaded evidence", () => {
  const cache = createExecutionHistory(readHistoryChildCompletion, 2);
  cache.remember(live("owned"));
  const unknown = [loaded()];
  expect(cache.project(workspacePath, scope.threadId, unknown)).toBe(unknown);
  expect(unknown[0].status).toBe("unknown");
  expect(unknown[0].durationMs).toBeUndefined();
  const history = loaded({ status: "completed" });
  const old = loaded({ turnId: "older", status: "completed" });
  const projected = cache.project(workspacePath, scope.threadId, [old, history]);
  expect(projected[0]).toBe(old);
  expect(projected[1]).toEqual({ ...history, durationMs: 16 });
  expect(history.durationMs).toBeUndefined();
  expect(cache.read(workspacePath, scope.threadId, old.turnId)?.host.requestId).toBeUndefined();
  cache.project(workspacePath, scope.threadId, [loaded({ turnId: "newer" })]);
  expect(cache.read(workspacePath, scope.threadId, old.turnId)).toBeUndefined();
  expect(cache.read(workspacePath, scope.threadId, scope.turnId)?.host.links?.queueId).toBe(
    "owned",
  );
  cache.invalidate(workspacePath, scope.threadId);
  expect(cache.read(workspacePath, scope.threadId, scope.turnId)).toBeUndefined();
});

test("opt-in observation separates owners even when request IDs are reused", () => {
  const main = live("reused-request");
  const side = live("reused-request", { origin: "sidechat" });
  const seen: ExecutionObservation[] = [];
  const emit = (event: ExecutionObservation) => {
    seen.push(event);
  };
  const observe = () => emit;
  emitExecutionObservation(undefined, main, "submitted");
  emitExecutionObservation(
    () => {
      throw Error("unavailable getter");
    },
    main,
    "submitted",
  );
  expect(seen).toEqual([]);
  emitExecutionObservation(observe, main, "submitted");
  emitExecutionObservation(observe, side, "submitted");
  emitExecutionObservation(observe, main, "accepted");
  expect(seen[0].traceKey).toEqual(expect.any(Number));
  expect(seen[1].traceKey).toEqual(expect.any(Number));
  expect(seen[1].traceKey).not.toBe(seen[0].traceKey);
  expect(seen[2].traceKey).toBe(seen[0].traceKey);
  expect(seen.map(({ origin }) => origin)).toEqual(["mobile", "sidechat", "mobile"]);
  expect(JSON.stringify(seen)).not.toMatch(/reused-request|thread|workspacePath/);
});

test("does not promote a recovered outcome into wire status or use it to repair a conflicting page", () => {
  const cache = createExecutionHistory(readHistoryChildCompletion);
  const read = () => cache.read(workspacePath, scope.threadId, scope.turnId);
  cache.remember(
    live("owned", { terminal: undefined, durationMs: undefined, recoveredTerminal: "completed" }),
  );
  cache.project(workspacePath, scope.threadId, [loaded()]);
  expect(read()?.turn).toStrictEqual({ id: scope.turnId, durationMs: null, items: [] });
  expect(read()?.host).toMatchObject({ recoveredTerminal: "completed", unconfirmed: "unknown" });
  cache.project(workspacePath, scope.threadId, [loaded({ status: "interrupted", durationMs: 20 })]);
  const later = [loaded({ status: "completed" })];
  expect(cache.project(workspacePath, scope.threadId, later)).toBe(later);
  expect(read()?.turn).toStrictEqual({ id: scope.turnId, durationMs: null, items: [] });
  expect(read()?.host.unconfirmed).toBe("conflict");
});

test("a completion item can only close its original child, even across cached pages", () => {
  const cache = createExecutionHistory(readHistoryChildCompletion);
  const spawn = { ...scope, type: "childThreadsCreated" as const, childThreadIds: ["A", "B"] };
  const finish = (childThreadId: string) => ({
    ...scope,
    type: "subAgentCompleted" as const,
    childThreadId,
    itemId: "result-1",
  });
  const read = () => cache.read(workspacePath, scope.threadId, scope.turnId);
  cache.project(workspacePath, scope.threadId, [
    loaded({ events: [spawn, finish("A"), finish("B")] }),
  ]);
  const children = [
    { kind: "child", id: "A", status: "closed", itemId: "result-1" },
    { kind: "child", id: "B", status: "unknown" },
  ];
  expect(read()?.host.references).toStrictEqual(children);
  cache.project(workspacePath, scope.threadId, [loaded({ events: [spawn, finish("B")] })]);
  expect(read()?.host.references).toStrictEqual(children);
  expect(read()?.turn?.items).toStrictEqual([{ type: "subAgentActivity", id: "result-1" }]);
});

test("a passive child result cannot steal the id of a history item after the spawn", () => {
  const agentThreadId = "abcdef01-2222-4222-8222-222222222222";
  const [turn] = readHistory(scope.threadId, [
    {
      id: scope.turnId,
      status: "completed",
      itemsView: "full",
      items: [
        { type: "subAgentActivity", kind: "started", id: "start", agentThreadId },
        { type: "agentMessage", id: "shared", text: "private" },
        { type: "subAgentActivity", kind: "completed", id: "shared", agentThreadId },
      ],
    },
  ]);
  const record = readHistoryExecution(workspacePath, turn, readHistoryChildCompletion);
  expect(record.turn.items).toStrictEqual([{ id: "shared", type: "agentMessage" }]);
  expect(record.host.references).toStrictEqual([
    { kind: "child", id: agentThreadId, status: "unknown" },
  ]);
});
