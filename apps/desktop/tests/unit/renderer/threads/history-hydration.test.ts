import { expect, test } from "vite-plus/test";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState";
import type { ConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";
import {
  isItemEvent,
  reconcileItem,
  settleContextCompactions,
  type ChatItem,
} from "@shared/conversation/timelineItems.ts";

const workspacePath = "/project";
const scope = { threadId: "thread", turnId: "turn" };
const ref = { ...scope, itemId: "same" };
const command = {
  ...ref,
  type: "commandCompleted",
  command: "check",
  cwd: workspacePath,
  status: "completed",
  aggregatedOutput: null,
  exitCode: 0,
} as const;

function load(events: ConversationEvent[], fields?: Partial<RestoredTurn>) {
  return chatReducer(initialChatState(workspacePath), {
    type: "historyLoaded",
    attempt: 0,
    workspacePath,
    threadId: scope.threadId,
    turns: [{ ...scope, events, status: "completed", prompt: "prompt", ...fields }],
  });
}

test("restoring a turn matches immutable updates across item namespaces, late receipts and prompt boundaries", () => {
  const detail = {
    ...ref,
    type: "toolDetail",
    toolType: "reasoning",
    title: "note",
    status: "inProgress",
    text: "a",
  } as const;
  const artifact = {
    ...ref,
    type: "generatedArtifact",
    filename: "first.png",
    base64: "",
    width: 1,
    height: 1,
  } as const;
  const events: ConversationEvent[] = [
    { ...ref, type: "delta", text: "draft", phase: "commentary" },
    { ...ref, type: "planDelta", text: "step" },
    { ...ref, type: "commandOutputDelta", delta: "log" },
    { ...ref, type: "message", text: "answer" },
    { ...ref, type: "delta", text: "late" },
    command,
    { ...ref, type: "commandOutputDelta", delta: "late" },
    { ...ref, type: "plan", text: "done" },
    detail,
    { ...detail, delta: true, text: "b", status: "completed" },
    detail,
    artifact,
    { ...artifact, filename: "later.png" },
    { ...ref, type: "contextCompaction", status: "running" },
    { ...ref, type: "collabActivity", stage: "completed", tool: "wait", status: "failed" },
    { ...ref, type: "collabActivity", stage: "started", tool: "wait", status: "inProgress" },
    {
      ...ref,
      type: "mcpToolCall",
      stage: "completed",
      server: "s",
      tool: "t",
      status: "completed",
    },
    { ...scope, type: "delta", text: "anonymous" },
    { ...scope, type: "delta", text: "+" },
    { ...scope, itemId: "undefined", type: "message", text: "literal" },
  ];
  let expected: ChatItem[] = [];
  for (const event of events) if (isItemEvent(event)) expected = reconcileItem(expected, event);
  events.push(
    { ...ref, threadId: "other", type: "message", text: "foreign" },
    { ...ref, turnId: "other", type: "message", text: "foreign" },
    { ...scope, type: "childThreadsCreated", childThreadIds: ["b", "a"] },
    { ...scope, type: "childThreadsCreated", childThreadIds: ["a", "c"] },
  );
  const turn = load(events, {
    prompt: "a\nb\nc\nd",
    promptBreaks: [2, 4, 6],
    promptEventOffsets: [3, 8, events.length],
  }).turns[0];
  expect(turn.items).toStrictEqual(settleContextCompactions(expected));
  expect(turn.items).toMatchObject([
    { kind: "reply", text: "answer", phase: "commentary" },
    { kind: "reply", plan: true, text: "done" },
    { kind: "command", output: "log" },
    { kind: "toolDetail", text: "ab" },
    { kind: "generatedArtifact", artifact: { filename: "first.png" } },
    { kind: "contextCompaction", status: "unknown" },
    { kind: "collabActivity", status: "failed" },
    { kind: "mcpToolCall" },
    { text: "anonymous+" },
    { text: "literal" },
  ]);
  expect(turn.followUps?.map((message) => message.activityIndex)).toEqual([3, 3, 10]);
  expect(turn.childThreadIds).toEqual(["b", "a", "c"]);
});

test("file receipts only invalidate checks already settled at that position, in first-seen order", () => {
  const checked = (itemId: string) =>
    ({
      ...command,
      itemId,
      check: {
        ...scope,
        itemId,
        id: "verify",
        label: "Check",
        outcome: "passed",
        freshness: "unknown",
        workspaceRoot: workspacePath,
        scope: ["a.ts"],
      },
    }) as const;
  const change = {
    ...ref,
    type: "fileChange",
    stage: "completed",
    status: "completed",
    changes: [{ path: "/project/a.ts", diff: "+a", operation: "add" }],
  } satisfies ConversationEvent;
  const turn = load([
    { ...command, type: "commandStarted", status: "inProgress", exitCode: null },
    checked("second"),
    change,
    checked(ref.itemId),
    change,
    { ...change, itemId: "next" },
    { ...change, itemId: "explicit", checksChanged: [] },
  ]).turns[0];
  const second = { ...scope, itemId: "second" };
  expect(turn.items).toMatchObject([
    { kind: "command" },
    { kind: "command" },
    { kind: "fileChange", checksChanged: [second] },
    { kind: "fileChange", checksChanged: [ref, second] },
    { kind: "fileChange" },
  ]);
  expect(turn.items.at(-1)).not.toHaveProperty("checksChanged");
});

test("an 8192-event page preserves first appearances without mutating inputs or another turn with reused IDs", () => {
  const events = Array.from({ length: 8192 }, (_, i): ConversationEvent =>
    i % 4 === 0
      ? { ...command, itemId: `id-${i}` }
      : { ...scope, itemId: `id-${i}`, type: "message", text: String(i) },
  );
  for (const event of events) Object.freeze(event);
  Object.freeze(events);
  const state = load([{ ...command, itemId: "id-0", command: "live" }], { historyBefore: "page" });
  const previous = state.turns[0].items;
  Object.freeze(previous);
  const next = chatReducer(state, {
    type: "prependHistory",
    workspacePath,
    threadId: scope.threadId,
    before: "page",
    turns: [
      {
        ...scope,
        turnId: "earlier",
        events: events.map((e) => ({ ...e, turnId: "earlier" })),
        prompt: "prompt",
        status: "completed",
      },
    ],
  });
  expect(next.turns[0].items).toStrictEqual(load(events).turns[0].items);
  expect(next.turns[0].items.map((item) => item.itemId)).toEqual(events.map((_, i) => `id-${i}`));
  expect(next.turns[1].items).toBe(previous);
  expect(previous).toMatchObject([{ kind: "command", command: "live" }]);
});
