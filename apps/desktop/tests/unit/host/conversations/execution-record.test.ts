import { expect, test, vi } from "vite-plus/test";
import { firstTextElapsed } from "@host/orchestration/execution/firstText.ts";
import { readExecutionRecord } from "@host/orchestration/execution/executionRecord.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import type { Conversation, Submission } from "@host/workspace/turns/mainChatSubmission.ts";
import type { ConversationEvent } from "@shared/conversation/conversation.ts";

const workspace = { path: "project", name: "Project" };
const turn = { type: "turn", threadId: "thread", turnId: "turn" } as const;
const delta = { ...turn, type: "delta", text: "text not retained" } as const;
const completed = { ...turn, type: "completed" } as const;

function submission(requestId: string, origin?: Submission["origin"]): Submission {
  return {
    workspace,
    requestId,
    origin,
    conversation: { threadId: turn.threadId } as Conversation,
    firstTextStart: 100,
  };
}

test("calculates first text only for eligible events and an available monotonic start", () => {
  const now = vi.spyOn(performance, "now").mockReturnValue(100);
  try {
    expect(firstTextElapsed(undefined, delta)).toBeUndefined();
    expect(firstTextElapsed(100, { ...delta, text: " \n\t\uFEFF" })).toBeUndefined();
    expect(firstTextElapsed(100, { ...delta, type: "planDelta", itemId: "plan" })).toBeUndefined();
    expect(now).not.toHaveBeenCalled();
    expect(firstTextElapsed(100, delta)).toBe(0);
    expect(firstTextElapsed(0, { ...delta, type: "message" })).toBe(100);
  } finally {
    now.mockRestore();
  }
});

test("projects only the active submission's accepted turn without filtering forwarded events", async () => {
  const onEvent = vi.fn();
  const onFirstText = vi.fn();
  const publish = vi.fn();
  const lane = createWorkspaceRuntime(async () => [], { onEvent, onFirstText }, publish);
  const active = submission("mobile-request", "mobile");
  const other = submission("other-request");
  lane.state.current = workspace;
  lane.state.active = active;
  const initial = readExecutionRecord(active);
  const now = vi.spyOn(performance, "now").mockReturnValue(120);
  try {
    const events: ConversationEvent[] = [
      { ...turn, threadId: "child" },
      completed, // A terminal receipt before a turn/start acknowledgement cannot bind the turn.
      turn,
      { ...turn, turnId: "other-turn" },
      { ...delta, threadId: "child" },
      { ...delta, turnId: "other-turn" },
      { ...delta, text: " " },
      { ...delta, itemId: "answer" },
      { ...delta, itemId: "answer" },
      { ...delta, type: "message", itemId: "answer" },
      { ...completed, turnId: "other-turn", durationMs: 18 },
      completed,
      { ...completed, durationMs: 35 },
      { ...completed, durationMs: 40 },
    ];
    lane.publishTurnEvent(other, turn);
    for (const event of events) lane.publishTurnEvent(active, event);

    expect(initial).toEqual({
      host: { origin: "mobile", workspacePath: workspace.path, requestId: "mobile-request" },
    });
    expect(readExecutionRecord(other).turn).toBeUndefined();
    expect(readExecutionRecord(active)).toStrictEqual({
      threadId: turn.threadId,
      turn: {
        id: turn.turnId,
        status: "completed",
        durationMs: 35,
        items: [{ id: "answer", type: "agentMessage" }],
      },
      host: {
        origin: "mobile",
        workspacePath: workspace.path,
        requestId: "mobile-request",
        firstTextMs: 20,
      },
    });
    expect(lane.state.latestTurn?.interrupted).toBe(false);
    expect(onFirstText.mock.calls).toEqual([[turn.threadId, turn.turnId, 20]]);
    expect(onEvent.mock.calls.map(([event]) => event)).toEqual(events);
    expect(publish.mock.calls.map(([message]) => message.event)).toEqual(events);
  } finally {
    now.mockRestore();
    await lane.close();
  }
});

test("keeps missing time unknown and does not attribute late receipts to the next request", async () => {
  const onFirstText = vi.fn();
  const lane = createWorkspaceRuntime(async () => [], { onEvent: () => {}, onFirstText });
  const active = submission("original");
  const retry = submission("retry");
  lane.state.current = workspace;
  lane.state.active = active;
  try {
    lane.publishTurnEvent(active, turn);
    lane.publishTurnEvent(active, { ...completed, type: "interrupted", durationMs: NaN });
    lane.publishTurnEvent(active, delta);
    expect(readExecutionRecord(active)).toMatchObject({
      turn: { status: "interrupted", durationMs: null },
      host: { firstTextMs: undefined },
    });
    expect(lane.state.latestTurn?.interrupted).toBe(true);
    expect(onFirstText).not.toHaveBeenCalled();

    lane.state.active = retry;
    lane.publishTurnEvent(retry, { ...turn, turnId: "retry-turn" });
    lane.publishTurnEvent(active, { ...completed, type: "interrupted", durationMs: 10 });
    lane.publishTurnEvent(retry, { ...completed, durationMs: 10 });
    expect(readExecutionRecord(retry)).toMatchObject({
      host: { requestId: "retry", unconfirmed: "unknown" },
      turn: { id: "retry-turn", durationMs: null },
    });
    expect(readExecutionRecord(active).turn?.durationMs).toBeNull();
    expect(readExecutionRecord(retry).turn).not.toHaveProperty("status");

    lane.publishTurnEvent(retry, { ...completed, turnId: "retry-turn", durationMs: 0 });
    expect(readExecutionRecord(retry)).toMatchObject({
      turn: { status: "completed", durationMs: 0 },
    });
  } finally {
    await lane.close();
  }
});

test("detaches wire items and host-only references without retaining payloads or synthetic IDs", async () => {
  const lane = createWorkspaceRuntime(async () => [], { onEvent() {} });
  const active = submission("request");
  lane.state.current = workspace;
  lane.state.active = active;
  try {
    const cmd = {
      ...turn,
      itemId: "cmd",
      command: "private",
      cwd: "private",
      aggregatedOutput: "private",
      exitCode: null,
    };
    lane.publishTurnEvent(active, turn);
    lane.publishTurnEvent(active, { ...cmd, type: "commandStarted", status: "inProgress" });
    lane.publishTurnEvent(active, {
      ...turn,
      type: "fileApprovalClosed",
      itemId: "patch",
      approvalKey: "approval",
    });
    const before = readExecutionRecord(active);
    lane.publishTurnEvent(active, {
      ...cmd,
      type: "commandCompleted",
      status: "completed",
      exitCode: 0,
    });
    const tool = {
      ...turn,
      type: "toolDetail",
      title: "private",
      text: "private",
      status: "completed",
    } as const;
    lane.publishTurnEvent(active, {
      ...tool,
      itemId: "plan-progress:turn",
      toolType: "planProgress",
    });
    lane.publishTurnEvent(active, { ...tool, itemId: "dynamic", toolType: "dynamicToolCall" });
    lane.publishTurnEvent(active, {
      ...turn,
      type: "contextCompaction",
      itemId: "compact",
      status: "completed",
    });
    lane.publishTurnEvent(active, { ...turn, type: "message", text: "private" });
    const record = readExecutionRecord(active);
    expect(before.turn?.items).toStrictEqual([
      { type: "commandExecution", id: "cmd", status: "inProgress" },
    ]);
    expect(record.turn?.items).toStrictEqual([
      { type: "commandExecution", id: "cmd", status: "completed" },
      { type: "dynamicToolCall", id: "dynamic" },
      { type: "contextCompaction", id: "compact" },
    ]);
    expect(record.host.references).toStrictEqual([
      { kind: "approval", id: "approval", itemId: "patch", status: "closed" },
    ]);
    expect(record.turn?.items[0]).not.toBe(active.references?.items?.get("cmd"));
    expect(record.host.references?.[0]).not.toBe(active.references?.host?.get("approval:approval"));
    expect(JSON.stringify(record)).not.toContain("private");
  } finally {
    await lane.close();
  }
});
