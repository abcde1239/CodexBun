import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getConversationHistory } from "@renderer/services/conversations/conversation";
import { Chat } from "@renderer/features/threads/components/Chat";
import { expect, test, vi } from "vite-plus/test";
import {
  activeTurnTarget,
  interruptedTurnTarget,
  chatReducer,
  initialChatState,
  type ChatState,
} from "@renderer/features/threads/state/chatState";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";

const { readHistory } = vi.hoisted(() => ({ readHistory: vi.fn() }));
vi.mock("@renderer/services/platform/electrobun", () => ({
  isDesktop: true,
  getDesktopRpc: async () => ({ request: { getConversationHistory: readHistory } }),
  subscribeConversation: vi.fn(),
}));

const workspacePath = "D:\\代码\\project";
const requestId = "request-1";
const ids = { threadId: "thread", turnId: "turn" };
const opened = initialChatState(workspacePath);
const read = { workspacePath, attempt: 0 };
const ready = chatReducer(opened, { type: "historyLoaded", ...read, turns: [] });
const empty: ChatState = { ...ready, draft: "保留这段\n输入" };
const pending = chatReducer(empty, { type: "submit", requestId });
function receive(
  state: ChatState,
  event: DesktopConversationEvent["event"],
  scope = { workspacePath, requestId },
) {
  return chatReducer(state, { type: "receive", message: { ...scope, event } });
}

test("compares the first confirmed live model against the restored thread model", () => {
  const previousModel = { model: "gpt-6.1-sol" };
  const nextModel = { model: "gpt-6.2-astra" };
  const restored: RestoredTurn = {
    threadId: ids.threadId,
    turnId: "earlier",
    prompt: "earlier prompt",
    status: "completed",
    events: [],
  };
  const history = chatReducer(opened, {
    type: "historyLoaded",
    ...read,
    threadId: ids.threadId,
    modelDisplay: previousModel,
    turns: [restored],
  });
  expect(history.turns[0]?.modelDisplay).toBeUndefined();
  const submitted = chatReducer(
    { ...history, draft: "next prompt" },
    { type: "submit", requestId, threadId: ids.threadId },
  );
  expect(submitted.turns.at(-1)?.previousModelDisplay).toBeUndefined();
  const started = receive(submitted, { type: "turn", ...ids, modelDisplay: nextModel });
  expect(started.modelDisplay).toEqual(nextModel);
  expect(started.turns.at(-1)).toMatchObject({
    previousModelDisplay: previousModel,
    modelDisplay: nextModel,
  });
  const completed = receive(started, { type: "completed", ...ids });
  const refreshed = chatReducer(completed, {
    type: "routeHistory",
    value: {
      threadId: ids.threadId,
      turns: [restored, { ...restored, turnId: ids.turnId }],
      modelDisplay: nextModel,
      revision: "refreshed",
    },
  });
  expect(refreshed.turns.at(-1)).toMatchObject({
    previousModelDisplay: previousModel,
    modelDisplay: nextModel,
  });
});

test.each(["completed", "interrupted"] as const)(
  "only the bound live turn accepts context usage on %s",
  (type) => {
    const running = receive(pending, { type: "turn", ...ids });
    const terminal = { type, ...ids, contextUsage: { used: 30, window: 100 } } as const;
    expect(running.turns[0]?.contextUsage).toBeUndefined();
    expect(receive(running, { ...terminal, turnId: "old" })).toBe(running);
    expect(receive(running, { ...terminal, threadId: "foreign" })).toBe(running);
    expect(receive(running, terminal, { workspacePath, requestId: "old" })).toBe(running);
    expect(receive(pending, terminal).turns[0]?.contextUsage).toBeUndefined();
    const settled = receive(running, terminal);
    expect(settled.turns[0]).toMatchObject({ status: type, contextUsage: terminal.contextUsage });
    expect(receive(settled, { ...terminal, contextUsage: { used: 99, window: 100 } })).toBe(
      settled,
    );

    const routeHistory = {
      threadId: ids.threadId,
      turns: [{ ...ids, prompt: empty.draft, status: type, events: [] }],
      revision: "refreshed",
    };
    const refreshed = chatReducer(settled, { type: "routeHistory", value: routeHistory });
    expect(refreshed.turns[0]?.contextUsage).toEqual(terminal.contextUsage);
    const restored = chatReducer(opened, { type: "routeHistory", value: routeHistory });
    expect(restored.turns[0]?.contextUsage).toBeUndefined();
  },
);

test("a Computer turn preserves draft edits while waiting for the engine", () => {
  const sent = chatReducer(
    { ...ready, draft: "@Computer 查看" },
    { type: "submit", requestId, computerUse: true },
  );
  const edited = { ...sent, draftRevision: sent.draftRevision + 1, draft: "a new message" };
  const started = { type: "turn", ...ids } as const;
  expect(receive(edited, started, { workspacePath: "other", requestId })).toBe(edited);
  expect(receive(edited, started, { workspacePath, requestId: "other" })).toBe(edited);
  const running = receive(edited, started);
  expect(running.draft).toBe(edited.draft);
  expect(running.turns[0]?.computerProgress).toBeUndefined();
  const done = receive(running, { type: "completed", ...ids });
  expect(done.draft).toBe(edited.draft);
  expect(done.turns[0]?.status).toBe("completed");
});

test.each([undefined, "saved-thread"])(
  "computer approvals on route %s require the current engine turn",
  (threadId) => {
    const local = chatReducer(empty, { type: "submit", requestId, threadId, computerUse: true });
    const display = { threadId: threadId ?? "new-thread", turnId: "computer-turn" };
    const request = {
      type: "commandApprovalRequested",
      ...display,
      itemId: "calculator",
      approvalKey: "a",
      command: "计算器",
      reason: null,
      cwd: workspacePath,
      hasRuleSuggestion: false,
      computerApproval: {
        version: 1,
        target: "计算器",
        scopes: ["once"],
        capabilities: ["launch"],
      },
    } satisfies import("@shared/conversation/conversation.ts").CommandApprovalEvent;
    const close = {
      type: "commandApprovalClosed",
      ...display,
      itemId: request.itemId,
      approvalKey: request.approvalKey,
    } as const;
    expect(receive(local, request, { workspacePath, requestId: "other" })).toBe(local);
    if (threadId) expect(receive(local, { ...request, threadId: "other" })).toBe(local);
    expect(receive(local, request)).toBe(local);
    const bound = receive(local, { type: "turn", ...display });
    const waiting = receive(bound, request);
    expect(waiting.turns[0].approvals).toEqual([request]);
    expect(waiting.turns[0].threadId).toBe(display.threadId);
    expect(activeTurnTarget(waiting)).toMatchObject(display);
    expect(receive(waiting, { ...close, threadId: "other" })).toBe(waiting);
    expect(receive(waiting, { ...close, turnId: "other" })).toBe(waiting);
    expect(receive(waiting, { ...close, itemId: "other" })).toBe(waiting);
    const answered = receive(waiting, close);
    expect(answered.turns[0].approvals).toEqual([]);
    expect(receive(answered, request)).toBe(answered);
    expect(receive(answered, { ...request, threadId: "other", approvalKey: "b" })).toBe(answered);
    const again = receive(answered, {
      ...request,
      approvalKey: "b",
    });
    expect(again.turns[0].approvals).toHaveLength(1);
    expect(receive(again, close)).toBe(again);
    const done = receive(again, { type: "interrupted", ...display });
    expect(done.turns[0].approvals).toEqual([]);
    expect(done.turns[0].threadId).toBe(display.threadId);
    expect(done.turns[0].turnId).toBe(display.turnId);
    expect(interruptedTurnTarget(done)).toMatchObject(display);
    expect(receive(done, request)).toBe(done);
  },
);

test("preserves identical deltas in order and reconciles the final text of each item in place", () => {
  const delta = { type: "delta", ...ids, itemId: "a", text: "哈" } as const;
  let state = receive(receive(pending, delta), delta);
  expect(state.turns[0].items[0]).toMatchObject({ text: "哈哈" });
  state = receive(state, { ...delta, itemId: "b", text: "第二段" });
  const final = { ...delta, type: "message", text: "第一段" } as const;
  state = receive(receive(receive(state, final), final), delta);
  expect(state.turns[0].items).toMatchObject([{ text: "第一段" }, { text: "第二段" }]);
  expect(state.turns[0].prompt).toBe(empty.draft);
});

test("reconciles duplicate compaction events in place and settles only evidenced completions", () => {
  const start = {
    type: "contextCompaction",
    ...ids,
    itemId: "compact",
    status: "running",
  } as const;
  const finish = { ...start, status: "completed" } as const;
  const unfinished = { ...start, itemId: "unfinished" };
  const phase = { type: "delta", ...ids, itemId: "note", text: "", phase: "commentary" } as const;
  const reply = { type: "message", ...ids, itemId: "note", text: "Working" } as const;
  const answer = { ...reply, itemId: "answer", text: "Done", phase: "final_answer" } as const;
  const events = [start, phase, start, finish, finish, start, reply, unfinished, answer] as const;
  const live = events.reduce((state, event) => receive(state, event), pending);
  expect(live.turns[0].items.map((item) => item.itemId)).toEqual([
    "compact",
    "note",
    "unfinished",
    "answer",
  ]);
  const settled = receive(live, { type: "completed", ...ids });
  const restored = chatReducer(opened, {
    type: "historyLoaded",
    ...read,
    threadId: ids.threadId,
    turns: [{ ...ids, status: "completed", events: [...events], prompt: "fixture" }],
  });
  expect(settled.turns[0].items).toStrictEqual(restored.turns[0].items);
  expect(settled.turns[0].items).toMatchObject([
    { kind: "contextCompaction", status: "completed" },
    { kind: "reply", text: "Working", phase: "commentary" },
    { kind: "contextCompaction", status: "unknown" },
    { kind: "reply", text: "Done", phase: "final_answer" },
  ]);
});

test("filters stale workspace, request, thread and turn events and ignores late failures after completion", () => {
  const active = receive(pending, { type: "turn", ...ids });
  const completed = { type: "completed", ...ids } as const;
  expect(receive(active, completed, { workspacePath: "elsewhere", requestId })).toBe(active);
  expect(receive(active, completed, { workspacePath, requestId: "old" })).toBe(active);
  expect(receive(active, { ...completed, threadId: "old" })).toBe(active);
  expect(receive(active, { ...completed, turnId: "old" })).toBe(active);
  const done = receive(active, completed);
  expect(done.turns[0].status).toBe("completed");
  expect(receive(done, { type: "error", message: "late acknowledgment failure" })).toBe(done);
  const edited = chatReducer(done, { type: "edit", text: "第二轮" });
  const next = chatReducer(edited, { type: "submit", requestId: "new" });
  expect(receive(next, { type: "delta", ...ids, text: "late" })).toBe(next);
  expect(next.turns.map((turn) => turn.prompt)).toEqual([empty.draft, "第二轮"]);
});

test("blocks concurrent submits and retains the prompt, partial answer and a newer draft on failure", () => {
  const partial = receive(pending, { type: "delta", ...ids, text: "部分回答" });
  const edited = chatReducer(partial, { type: "edit", text: "下一条" });
  expect(chatReducer(edited, { type: "submit", requestId: "duplicate" })).toBe(edited);
  const error = { type: "error", message: "引擎断开连接" } as const;
  const failed = receive(edited, error);
  expect(failed.draft).toBe("下一条");
  expect(failed.turns[0]).toMatchObject({
    status: "failed",
    prompt: empty.draft,
    error: error.message,
    items: [{ text: "部分回答" }],
  });
  expect(receive(pending, error).draft).toBe(empty.draft);
  expect(receive(failed, { type: "completed", ...ids })).toBe(failed);
});

const start = {
  ...ids,
  type: "commandStarted",
  itemId: "cmd",
  command: "Get-ChildItem",
  cwd: workspacePath,
  status: "inProgress",
  aggregatedOutput: null,
  exitCode: null,
} as const;
const chunk = { ...ids, type: "commandOutputDelta", itemId: "cmd", delta: "目录😀\n" } as const;
const finish = { ...start, type: "commandCompleted", status: "completed", exitCode: 0 } as const;

test("keeps text and interleaved commands in first-seen order and reconciles terminal snapshots", () => {
  const reply = { ...ids, type: "message", itemId: "first", text: "查看目录" } as const;
  let state = receive(receive(pending, reply), start);
  state = receive(receive(state, chunk), {
    ...finish,
    itemId: "other",
    status: "failed",
    exitCode: 7,
  });
  state = receive(receive(state, { ...reply, itemId: "last" }), chunk);
  state = receive(receive(state, finish), chunk);
  expect(state.turns[0].items).toMatchObject([
    { itemId: "first" },
    { itemId: "cmd", output: "目录😀\n目录😀\n", exitCode: 0 },
    { itemId: "other", status: "failed", exitCode: 7 },
    { itemId: "last" },
  ]);
  for (const aggregatedOutput of ["", "最终输出"]) {
    expect(receive(state, { ...finish, aggregatedOutput }).turns[0].items[1]).toMatchObject({
      output: aggregatedOutput,
    });
  }
});

test("rejects stale command output and handles output before start or a standalone decline", () => {
  const active = receive(pending, { ...ids, type: "turn" });
  expect(receive(active, chunk, { workspacePath: "other", requestId })).toBe(active);
  expect(receive(active, chunk, { workspacePath, requestId: "stale" })).toBe(active);
  expect(receive(active, { ...chunk, turnId: "old" })).toBe(active);
  expect(receive(active, { ...chunk, threadId: "foreign" })).toBe(active);
  const streamed = receive(receive(active, chunk), start);
  const declined = receive(streamed, {
    ...finish,
    itemId: "declined",
    status: "declined",
    exitCode: null,
  });
  expect(declined.turns[0].items).toMatchObject([
    { output: chunk.delta, command: start.command },
    { status: "declined", exitCode: null },
  ]);
});

test("replaces a file item in place, including empty final snapshots, without consuming text or commands", () => {
  const file = {
    ...ids,
    type: "fileChange",
    stage: "updated",
    status: "inProgress",
    itemId: "patch",
    changes: [{ path: "a", operation: "add", diff: "a" }],
  } as const;
  const first = { ...file, changes: [...file.changes] };
  const active = receive(receive(receive(pending, first), { ...start, itemId: "patch" }), {
    ...ids,
    type: "message",
    itemId: "patch",
    text: "done",
  });
  expect(receive(active, first, { workspacePath: "other", requestId })).toBe(active);
  const terminal = { ...first, stage: "completed", status: "declined", changes: [] } as const;
  const state = receive(receive(active, { ...terminal, changes: [] }), first);
  expect(state.turns[0].items).toMatchObject([
    { kind: "fileChange", changes: [], status: "declined", final: true },
    { kind: "command" },
    { kind: "reply" },
  ]);
  expect(
    receive(pending, { ...first, stage: "completed", status: "failed" }).turns[0].items,
  ).toMatchObject([{ kind: "fileChange", status: "failed", final: true }]);
});

const review = {
  ...ids,
  type: "fileApprovalRequested",
  itemId: "file",
  approvalKey: "first-key",
  reason: null,
  changes: [{ path: "a", operation: "add", diff: "+a" }],
} satisfies DesktopConversationEvent["event"];
const close = {
  ...ids,
  type: "fileApprovalClosed",
  itemId: review.itemId,
  approvalKey: review.approvalKey,
} as const;

test("closes only the matching review, never marks a write successful, and ignores replay", () => {
  const file = {
    ...ids,
    itemId: review.itemId,
    type: "fileChange",
    stage: "started",
    status: "inProgress",
    changes: review.changes,
  } as const;
  const active = receive(pending, file);
  const first = receive(active, review);
  expect(receive(first, review)).toBe(first);
  expect(receive(first, { ...close, itemId: "foreign" })).toBe(first);
  expect(receive(first, { ...close, approvalKey: "foreign" })).toBe(first);
  const other = { ...review, approvalKey: "other-key", itemId: "other-file" };
  const both = receive(first, other);
  expect(both.turns[0].approvals).toEqual([review, other]);
  const closed = receive(both, close);
  expect(closed.turns[0].approvals).toEqual([other]);
  expect(closed.turns[0].items).toBe(active.turns[0].items);
  expect(receive(closed, review)).toBe(closed);
  const replacement = { ...review, approvalKey: "new-key" };
  const renewed = receive(closed, replacement);
  expect(receive(renewed, close)).toBe(renewed);
  expect(renewed.turns[0].approvals).toEqual([other, replacement]);
});

test("drops approvals on completion or disconnect and isolates foreign workspace/request/turn events", () => {
  const active = receive(pending, review);
  for (const event of [close, review]) {
    expect(receive(active, event, { workspacePath: "different", requestId })).toBe(active);
    expect(receive(active, event, { workspacePath, requestId: "previous" })).toBe(active);
    expect(receive(active, { ...event, threadId: "different" })).toBe(active);
    expect(receive(active, { ...event, turnId: "different" })).toBe(active);
  }
  for (const state of [
    receive(active, { type: "completed", ...ids }),
    receive(active, { type: "error", message: "断开" }),
  ]) {
    expect(state.turns[0].approvals).toEqual([]);
    expect(receive(state, review)).toBe(state);
  }
});

test("stop requires a known active turn and does not unlock sending or discard streaming output", () => {
  const thread = receive(pending, { type: "thread", threadId: ids.threadId });
  const target = { workspacePath, requestId, ...ids };
  const stop = { type: "requestStop", target } as const;
  for (const state of [empty, pending, thread]) {
    expect(activeTurnTarget(state)).toBeUndefined();
    expect(chatReducer(state, stop)).toBe(state);
  }
  const partial = { type: "delta", ...ids, text: "第一段" } as const;
  const active = receive(receive(thread, partial), review);
  expect(activeTurnTarget(active)).toEqual(target);
  const stopping = chatReducer(active, stop);
  expect(stopping.turns[0]).toMatchObject({
    status: "pending",
    stop: { status: "requested" },
    approvals: [review],
  });
  expect(chatReducer(stopping, stop)).toBe(stopping);
  const streamed = receive(stopping, { ...partial, text: "。" });
  const edited = chatReducer(streamed, { type: "edit", text: "接着说" });
  const submit = { type: "submit", requestId: "next" } as const;
  expect(chatReducer(edited, submit)).toBe(edited);
  const done = receive(edited, { type: "interrupted", ...ids });
  expect(activeTurnTarget(done)).toBeUndefined();
  expect(done.turns[0]).toMatchObject({
    status: "interrupted",
    items: [{ text: "第一段。" }],
    approvals: [],
  });
  expect(done.draft).toBe("接着说");
  const next = chatReducer(done, submit);
  expect(next.turns[0]).toBe(done.turns[0]);
  expect(next.turns[1]).toMatchObject({ prompt: "接着说", status: "pending" });
  expect(receive(next, { type: "interrupted", ...ids })).toBe(next);
  expect(chatReducer(next, { type: "stopFailed", target, message: "late" })).toBe(next);
});

test("a failed stop is retryable, scoped to its turn, and never overrides a terminal event", () => {
  const target = { workspacePath, requestId, ...ids };
  const stop = { type: "requestStop", target } as const;
  const failure = { type: "stopFailed", target, message: "暂时不可用" } as const;
  const active = chatReducer(receive(receive(pending, chunk), review), {
    type: "edit",
    text: "草稿",
  });
  const stopping = chatReducer(active, stop);
  for (const other of [
    { workspacePath: "other" },
    { requestId: "old" },
    { threadId: "other" },
    { turnId: "old" },
  ]) {
    const foreign = { ...target, ...other };
    expect(chatReducer(active, { ...stop, target: foreign })).toBe(active);
    expect(chatReducer(stopping, { ...failure, target: foreign })).toBe(stopping);
    expect(
      receive(
        stopping,
        { type: "interrupted", threadId: foreign.threadId, turnId: foreign.turnId },
        foreign,
      ),
    ).toBe(stopping);
  }
  const failed = chatReducer(stopping, failure);
  expect(failed.turns[0]).toEqual({
    ...active.turns[0],
    stop: { status: "failed", message: failure.message },
  });
  expect(failed.draft).toBe(active.draft);
  expect(chatReducer(failed, { type: "submit", requestId: "next" })).toBe(failed);
  const retry = chatReducer(failed, stop);
  expect(retry.turns[0].stop).toEqual({ status: "requested" });
  for (const type of ["completed", "interrupted"] as const) {
    const done = receive(retry, { type, ...ids });
    expect(done.turns[0].status).toBe(type);
    expect(done.turns[0].stop).toBeUndefined();
    expect(chatReducer(done, failure)).toBe(done);
  }
});

test("keeps drafts editable but cannot submit until the current workspace read succeeds", () => {
  const failure = { type: "historyFailed", ...read, message: "读取超时" } as const;
  const success = { type: "historyLoaded", ...read, turns: [] } as const;
  const failed = chatReducer(opened, failure);
  expect(failed.history).toMatchObject({ status: "failed", message: failure.message });
  const retry = chatReducer(failed, { type: "retryHistory" });
  for (const locked of [opened, failed, retry]) {
    const withDraft = chatReducer(locked, { type: "edit", text: "草稿" });
    expect(withDraft.draft).toBe("草稿");
    expect(chatReducer(withDraft, { type: "submit", requestId })).toBe(withDraft);
  }
  for (const stale of [failure, success, { ...success, attempt: 1, workspacePath: "other" }]) {
    expect(chatReducer(retry, stale)).toBe(retry);
  }
  const loaded = chatReducer(chatReducer(retry, { type: "edit", text: "重试期间" }), {
    ...success,
    attempt: 1,
  });
  expect(loaded.draft).toBe("重试期间");
  expect(loaded.history.status).toBe("ready");
  expect(chatReducer(loaded, { ...failure, attempt: 1 })).toBe(loaded);
  expect(chatReducer(loaded, { type: "edit", text: "草稿" }).draft).toBe("草稿");
});

test("restores terminal turns in order, reconciles items and never replays approvals or prompts", () => {
  const reply = { ...ids, type: "message", itemId: "reply", text: "记录" } as const;
  const turns: RestoredTurn[] = [
    {
      ...ids,
      prompt: "只执行一次",
      status: "unknown",
      events: [
        reply,
        start,
        chunk,
        finish,
        finish,
        { ...reply, turnId: "other", text: "忽略" },
        review,
      ],
    },
    { ...ids, turnId: "2", prompt: "失败", status: "failed", events: [] },
    { ...ids, turnId: "3", prompt: "中止", status: "interrupted", events: [] },
    { ...ids, turnId: "4", prompt: "成功", status: "completed", events: [] },
  ];
  const restored = chatReducer(opened, { type: "historyLoaded", ...read, turns });
  expect(restored.turns.map(({ status, prompt }) => ({ status, prompt }))).toEqual(
    turns.map(({ status, prompt }) => ({ status, prompt })),
  );
  expect(restored.turns[0]).toMatchObject({
    approvals: [],
    items: [
      { kind: "reply", text: reply.text },
      { kind: "command", output: chunk.delta, final: true },
    ],
  });
  expect(activeTurnTarget(restored)).toBeUndefined();
  expect(restored.draft).toBe("");
  expect(chatReducer(restored, { type: "submit", requestId })).toBe(restored);
  const next = chatReducer(chatReducer(restored, { type: "edit", text: "继续" }), {
    type: "submit",
    requestId,
  });
  expect(next.turns.slice(0, -1)).toEqual(restored.turns);
  expect(next.turns.at(-1)).toMatchObject({ prompt: "继续", status: "pending" });
});

test("the first render stays quiet and blocks only submission", () => {
  const html = renderToStaticMarkup(createElement(Chat, { workspacePath }));
  expect(html).not.toMatch(/正在读取对话记录|正在同步对话|重新读取对话记录|发送消息，开始/);
  expect(html).not.toMatch(/<textarea\b[^>]*\b(?:disabled|readonly)/i);
  expect(html).toMatch(/<button\b[^>]*type="submit"[^>]*\bdisabled/);
});

test("gives a cold history resume its own bounded RPC deadline", async () => {
  const turns: RestoredTurn[] = [{ ...ids, prompt: "hello", status: "completed", events: [] }];
  readHistory.mockResolvedValueOnce(turns);
  expect(await getConversationHistory(workspacePath)).toBe(turns);
  expect(readHistory).toHaveBeenCalledExactlyOnceWith(
    { workspacePath },
    { maxRequestTime: 60_000 },
  );
});

test("reconciliation preserves later edits, never offers continue and can refresh history without resending", () => {
  const running = receive(pending, { type: "turn", ...ids });
  const edited = chatReducer(running, { type: "edit", text: "a newer draft" });
  const result = receive(edited, {
    type: "error",
    recoveryStatus: "interrupted",
    message: "来自只读核实",
  });
  expect(result.turns.at(-1)).toMatchObject({
    status: "interrupted",
    recoveryStatus: "interrupted",
  });
  expect(interruptedTurnTarget(result)).toBeUndefined();
  const refreshed = chatReducer(result, { type: "refreshOutcome" });
  expect(refreshed.history.status).toBe("loading");
  expect(refreshed.draft).toBe("a newer draft");
  expect(chatReducer(running, { type: "refreshOutcome" })).toBe(running);
});

test("an independent history refresh never erases or text-matches a pre-ACK submission", () => {
  const submission = chatReducer(empty, { type: "submit", threadId: ids.threadId, requestId });
  const local = receive(submission, {
    type: "error",
    recoveryStatus: "unknown",
    message: "结果待核实",
  });
  expect(local.draft).toBe("");
  expect(local.turns[0].retainedDraftRevision).toBeUndefined();
  expect(
    receive(chatReducer(submission, { type: "edit", text: "next" }), {
      type: "error",
      recoveryStatus: "unknown",
      message: "未确认",
    }).draft,
  ).toBe("next");
  const reading = chatReducer(local, { type: "refreshOutcome" });
  const loaded = chatReducer(reading, {
    type: "historyLoaded",
    workspacePath,
    attempt: 1,
    turns: [
      {
        threadId: ids.threadId,
        turnId: "unrelated",
        prompt: empty.draft,
        events: [],
        status: "completed",
      },
    ],
  });
  expect(loaded.turns.map((t) => [t.turnId, t.status])).toEqual([
    ["unrelated", "completed"],
    [undefined, "unknown"],
  ]);
});

test("a pre-ACK recovery notice cannot follow another thread or an unproven empty history", () => {
  const notice = receive(
    chatReducer(empty, { type: "submit", threadId: ids.threadId, requestId }),
    { type: "error", recoveryStatus: "unknown", message: "未确认" },
  );
  const reading = chatReducer(notice, { type: "refreshOutcome" });
  for (const turns of [
    [],
    [
      {
        threadId: "different",
        turnId: "elsewhere",
        prompt: "same",
        status: "completed" as const,
        events: [],
      },
    ],
  ]) {
    const loaded = chatReducer(reading, { type: "historyLoaded", ...read, attempt: 1, turns });
    expect(loaded.turns.some((t) => t.recoveryStatus)).toBe(false);
  }
});

test("empty validated thread snapshot retains just its own notice, without reusing submitted handles", () => {
  const old = { kind: "skills" as const, handle: "old", name: "fixture" };
  const pending = chatReducer(
    { ...empty, resourceReferences: [old] },
    { type: "submit", requestId, threadId: ids.threadId },
  );
  const edited = chatReducer(pending, { type: "edit", text: "new text" });
  const local = receive(edited, { type: "error", recoveryStatus: "unknown", message: "未确认" });
  expect(local.draft).toBe("new text");
  expect(local.resourceReferences).toBeUndefined();
  const reading = chatReducer(local, { type: "refreshOutcome" });
  const snapshot = chatReducer(reading, {
    type: "historyLoaded",
    ...read,
    attempt: 1,
    threadId: ids.threadId,
    turns: [],
  });
  expect(snapshot.turns).toEqual(local.turns);
});

test("an explicit Computer turn accepts engine identity, streaming text and completion", () => {
  const selected = chatReducer(
    { ...ready, draft: "@Computer 查看" },
    { type: "submit", requestId, computerUse: true },
  );
  const started = receive(receive(selected, { type: "thread", threadId: ids.threadId }), {
    type: "turn",
    ...ids,
  });
  expect(started.turns[0]?.computerProgress).toBeUndefined();
  const streamed = receive(started, { type: "delta", ...ids, itemId: "a", text: "已查看" });
  expect(receive(streamed, { type: "completed", ...ids }).turns[0]).toMatchObject({
    ...ids,
    status: "completed",
    computerTask: true,
    items: [{ text: "已查看" }],
  });
});
