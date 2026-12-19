import { expect, test } from "vite-plus/test";
import { readHistory, readHistoryChildCompletion } from "@host/codex/threads/history.ts";

const parent = "11111111-1111-4111-8111-111111111111";
const child = "abcdef01-2222-4222-8222-222222222222";
const otherChild = "33333333-3333-4333-8333-333333333333";

function activity(kind: "started" | "completed", id: string, agentThreadId = child) {
  return { type: "subAgentActivity", kind, id, agentThreadId };
}

function turn(id: string, ...items: unknown[]) {
  return { id, status: "completed", itemsView: "full", items };
}

function spawns(snapshot: ReturnType<typeof readHistory>[number]) {
  return snapshot.events.filter((event) => event.type === "childThreadsCreated");
}

test("restores one host-only completion for a prior V2 spawn, without changing serialized history", () => {
  const start = activity("started", "spawn");
  const finish = activity("completed", "result", child.toUpperCase());
  const [baseline] = readHistory(parent, [turn("turn", start)]);
  const [restored] = readHistory(parent, [
    turn("turn", start, { ...start, id: "spawn-replay" }, finish, finish, {
      ...finish,
      id: "later-result",
    }),
  ]);
  const [spawn] = spawns(restored);
  expect(readHistoryChildCompletion(spawn)).toEqual({
    type: "subAgentCompleted",
    threadId: parent,
    turnId: "turn",
    itemId: "result",
    childThreadId: child,
  });
  expect(restored.events).toEqual(baseline.events);
  expect(JSON.stringify(restored)).toBe(JSON.stringify(baseline));
  expect(readHistoryChildCompletion({ ...spawn })).toBeUndefined();
  expect(readHistoryChildCompletion(spawns(baseline)[0])).toBeUndefined();
});

test("does not infer a completion from a different turn, parent, child, invalid item or prior absence", () => {
  const [early, crossTurn, malformed, other, parentActivity] = readHistory(parent, [
    turn("early", activity("completed", "early-result"), activity("started", "early-spawn")),
    turn("cross-turn", activity("completed", "later-result")),
    turn("malformed", activity("started", "spawn"), activity("completed", "x".repeat(257))),
    turn("other", activity("started", "other-spawn", otherChild), activity("completed", "result")),
    turn(
      "parent",
      activity("started", "self-spawn", parent),
      activity("completed", "self", parent),
    ),
  ]);
  expect(spawns(crossTurn)).toEqual([]);
  expect(spawns(parentActivity)).toEqual([]);
  for (const snapshot of [early, malformed, other]) {
    expect(spawns(snapshot)).toHaveLength(1);
    expect(readHistoryChildCompletion(spawns(snapshot)[0])).toBeUndefined();
  }

  const input = turn("turn", activity("started", "spawn"), activity("completed", "result"));
  const [anotherOwner] = readHistory(otherChild, [input]);
  expect(readHistoryChildCompletion(spawns(anotherOwner)[0])?.threadId).toBe(otherChild);
  const [unpairedOwner] = readHistory(parent, [turn("turn", activity("started", "spawn"))]);
  expect(readHistoryChildCompletion(spawns(unpairedOwner)[0])).toBeUndefined();
});

test("does not reuse a completion item ID for another child or match a V1 spawn", () => {
  const [restored] = readHistory(parent, [
    turn(
      "turn",
      activity("started", "first-spawn"),
      activity("started", "second-spawn", otherChild),
      activity("completed", "result"),
      activity("completed", "result", otherChild),
    ),
  ]);
  const [first, second] = spawns(restored);
  expect(readHistoryChildCompletion(first)?.childThreadId).toBe(child);
  expect(readHistoryChildCompletion(second)).toBeUndefined();

  const [legacy] = readHistory(parent, [
    turn(
      "legacy",
      {
        type: "collabAgentToolCall",
        id: "legacy-spawn",
        tool: "spawnAgent",
        status: "completed",
        senderThreadId: parent,
        receiverThreadIds: [child],
      },
      activity("completed", "result"),
    ),
  ]);
  expect(spawns(legacy)).toHaveLength(1);
  expect(readHistoryChildCompletion(spawns(legacy)[0])).toBeUndefined();
});

test("the V2 opt-out suppresses both spawn and completion evidence", () => {
  const [restored] = readHistory(
    parent,
    [turn("turn", activity("started", "spawn"), activity("completed", "result"))],
    { workspace: "fixture", includeV2ChildSpawns: false },
  );
  expect(restored.events).toEqual([]);
});
