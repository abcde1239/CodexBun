import { expect, test } from "vite-plus/test";
import { projectExecutionTurn } from "@host/orchestration/execution/executionRecord.ts";
import { mergeExecutionReferences } from "@host/orchestration/execution/executionReferences.ts";
import {
  observeExecutionEvent,
  type MutableExecutionObservation,
} from "@host/orchestration/execution/observeExecutionEvent.ts";
import type { ConversationEvent } from "@shared/conversation/conversation.ts";

const scope = { threadId: "parent", turnId: "turn" };
const workspacePath = "fixture";
const itemId = "same-item";
const child = "abcdef01-2222-4222-8222-222222222222";
const otherChild = "abcdef02-2222-4222-8222-222222222222";
const spawn = {
  ...scope,
  type: "childThreadsCreated",
  childThreadIds: [child, otherChild],
} satisfies ConversationEvent;
const completion = {
  ...scope,
  type: "subAgentCompleted",
  childThreadId: child.toUpperCase(),
  itemId,
} satisfies ConversationEvent;
const change = {
  ...scope,
  type: "fileChange",
  stage: "completed",
  status: "completed",
  itemId,
  changes: [{ path: "private path", operation: "add", diff: "private diff" }],
} satisfies ConversationEvent;
const tool = {
  ...scope,
  type: "mcpToolCall",
  stage: "completed",
  status: "failed",
  itemId,
  server: "private server",
  tool: "private tool",
} satisfies ConversationEvent;
const review = {
  ...scope,
  type: "toolDetail",
  toolType: "review",
  status: "completed",
  itemId,
  title: "private title",
  text: "private review",
} satisfies ConversationEvent;
const childUnknown = { kind: "child", id: child, status: "unknown" } as const;
const otherUnknown = { ...childUnknown, id: otherChild };
const closed = { ...childUnknown, itemId, status: "closed" } as const;

function live(events: ConversationEvent[]) {
  const submission: MutableExecutionObservation = { conversation: scope, turnId: scope.turnId };
  for (const event of events) observeExecutionEvent(submission, event);
  return projectExecutionTurn(
    scope.threadId,
    scope.turnId,
    submission,
    { workspacePath },
    submission.references,
  );
}

const claims = [
  {
    event: { ...scope, type: "message", itemId, text: "private message" },
    items: [{ type: "agentMessage", id: itemId }],
    host: [],
  },
  {
    event: { ...scope, type: "delta", itemId, text: "private delta" },
    items: [{ type: "agentMessage", id: itemId }],
    host: [],
  },
  { event: change, items: [{ type: "fileChange", id: itemId, status: "completed" }], host: [] },
  { event: tool, items: [{ type: "mcpToolCall", id: itemId, status: "failed" }], host: [] },
  { event: review, items: [], host: [{ kind: "tool", id: itemId, status: "completed" }] },
] as const;

for (const { event, items, host } of claims) {
  test(`a late parent ${event.type} defeats a colliding child claim`, () => {
    const read = (events: ConversationEvent[]) => live([spawn, ...events]);
    for (const events of [
      [completion, event],
      [event, completion],
    ]) {
      const record = read([
        ...events,
        completion,
        event,
        { ...completion, childThreadId: otherChild },
      ]);
      expect(record.turn.items).toStrictEqual(items);
      expect(record.host.references).toStrictEqual([childUnknown, otherUnknown, ...host]);
    }
  });

  test(`merged parent ${event.type} defeats a previously cached child claim`, () => {
    const childPage = live([spawn, completion]);
    const parentPage = live([event]);
    for (const [previous, incoming] of [
      [childPage, parentPage],
      [parentPage, childPage],
    ]) {
      const refs = mergeExecutionReferences(
        previous.turn.items,
        incoming.turn.items,
        previous.host.references,
        incoming.host.references,
      );
      const view = projectExecutionTurn(scope.threadId, scope.turnId, {}, { workspacePath }, refs);
      expect(view.turn.items).toStrictEqual(items);
      expect(view.host.references).toHaveLength(2 + host.length);
      expect(view.host.references).toEqual(
        expect.arrayContaining([childUnknown, otherUnknown, ...host]),
      );
    }
  });
}

test("preview, cross-owner evidence and replay cannot displace a valid same-turn completion", () => {
  const record = live([
    completion,
    spawn,
    { ...change, stage: "updated" },
    { ...change, threadId: child },
    { ...tool, turnId: "another-turn" },
    { ...completion, threadId: child },
    { ...scope, type: "completed", durationMs: 12 },
    completion,
    completion,
    { ...completion, childThreadId: otherChild },
  ]);
  expect(record.turn).toMatchObject({ status: "completed", durationMs: 12 });
  expect(record.turn.items).toStrictEqual([{ type: "subAgentActivity", id: itemId }]);
  expect(record.host.references).toStrictEqual([closed, otherUnknown]);
});

test("a merged page with contradictory child owners does not pick the last claimant", () => {
  const items = [{ type: "subAgentActivity", id: itemId }] as const;
  const refs = mergeExecutionReferences([], items, undefined, [
    closed,
    { ...closed, id: otherChild },
  ]);
  expect(refs?.items?.size ?? 0).toBe(0);
  expect([...refs!.host!.values()]).toStrictEqual([childUnknown, otherUnknown]);
});

test("a saturated child list stops scanning but existing parent items still settle", () => {
  const ids = Array.from({ length: 128 }, (_, i) => `child-${i}`);
  Object.defineProperty(ids, 127, {
    get() {
      throw Error("read beyond reference budget");
    },
  });
  const record = live([
    { ...tool, status: "inProgress", stage: "started" },
    { ...spawn, childThreadIds: ids },
    tool,
  ]);
  expect(record.host.references).toHaveLength(127);
  expect(record.turn.items).toEqual([{ type: "mcpToolCall", id: itemId, status: "failed" }]);
});
