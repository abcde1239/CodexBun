import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import type { DesktopConversationEvent, SubmitMessage } from "@shared/conversation/conversation.ts";
import type { AgentsConcurrencyLimit } from "@shared/settings/agentsConcurrency.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

let root: string;
let closeWorkspace: (() => Promise<unknown>) | undefined;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-agents-")));
  vi.resetAllMocks();
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
});
afterEach(async () => {
  try {
    await closeWorkspace?.();
  } finally {
    closeWorkspace = undefined;
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

async function setup(
  registered = true,
  onUsage?: import("@host/codex/runtime/usage.ts").UsageObserver,
  onFirstText?: (thread: string, turn: string, ms: number) => void,
) {
  const workspacePath = join(root, "project");
  const other = join(root, "other");
  mkdirSync(workspacePath);
  mkdirSync(other);
  const store = createThreadStore(join(root, "index"));
  const events = vi.fn<(notice: DesktopConversationEvent) => void>();
  const host = createWindowWorkspace(
    async () => [workspacePath],
    { onEvent: vi.fn(), onUsage, onFirstText },
    events,
    registered ? store : undefined,
    join(root, "scratch"),
  );
  closeWorkspace = () => host.close();
  await host.selectWorkspace();
  await host.getConversationHistory({ workspacePath });
  const submit = { workspacePath, requestId: "first", text: "fixture", expectedThreadId: null };
  return { host, events, submit, other, store };
}

function mockEngine(cwd: string, { complete = true, threadId = "thread", withModel = false } = {}) {
  let turns = 0;
  let finishTurn: (turnId: string) => void = () => {};
  const request =
    vi.fn<
      (
        method: string,
        params: unknown,
      ) => ReturnType<Awaited<ReturnType<typeof openAppServer>>["request"]>
    >();
  vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
    finishTurn = (turnId) =>
      options.onNotification?.({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    request.mockImplementation(async (method) => {
      if (method === "thread/start" || method === "thread/resume")
        return {
          ...readOnlyReceipt(threadId, cwd),
          ...(withModel && { modelProvider: "fixture", model: "fixture-model" }),
        };
      if (method === "turn/start") {
        const id = `turn-${++turns}`;
        if (complete || turns > 1) finishTurn(id);
        return { turn: { id } };
      }
      throw new Error(`Unexpected engine request: ${method}`);
    });
    return { request, close: vi.fn(async () => {}) };
  });
  return { request, finish: (turnId: string) => finishTurn(turnId) };
}

test.each<AgentsConcurrencyLimit | undefined>([undefined, 1, 2, 3, 4, 6, 12])(
  "sends only the exact new-thread config override for preference %s",
  async (limit) => {
    const { host, events, submit, store } = await setup();
    const { request } = mockEngine(submit.workspacePath);
    host.submitMessage({
      ...submit,
      ...(limit === undefined ? {} : { agentsConcurrencyLimit: limit }),
    });
    await vi.waitFor(() =>
      expect(events).toHaveBeenCalledWith(
        expect.objectContaining({
          event: expect.objectContaining({ type: "completed" }),
        }),
      ),
    );
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start"]);
    const start = request.mock.calls[0]![1];
    expect(start).toMatchObject({
      cwd: submit.workspacePath,
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    if (limit === undefined) expect(start).not.toHaveProperty("config");
    else
      expect(start).toHaveProperty("config", {
        "agents.max_concurrent_threads_per_session": limit,
      });
    expect(request.mock.calls[1]![1]).not.toHaveProperty("config");
    expect(store.projectThreads(submit.workspacePath).activeThreadId).toBe("thread");
    expect(() =>
      host.submitMessage({
        ...submit,
        requestId: "second",
        expectedThreadId: "thread",
        agentsConcurrencyLimit: 1,
      }),
    ).toThrow(/已登记项目的新主聊天/);
    expect(() =>
      host.submitMessage({ ...submit, requestId: "second", agentsConcurrencyLimit: 1 }),
    ).toThrow(/会话已切换/);
  },
);

test("rejects invalid and out-of-scope overrides before opening an engine", async () => {
  const { host, submit, other } = await setup();
  for (const agentsConcurrencyLimit of [null, "inherit", "2", 0, -1, 13, 1.5, true, { value: 2 }]) {
    expect(() =>
      host.submitMessage({ ...submit, agentsConcurrencyLimit } as SubmitMessage),
    ).toThrow(/无效/);
  }
  const override = { ...submit, agentsConcurrencyLimit: 2 } as const;
  expect(() => host.submitMessage({ ...override, workspacePath: other })).toThrow();
  expect(() => host.submitMessage({ ...override, expectedThreadId: undefined })).toThrow(
    /新主聊天/,
  );
  expect(() => host.submitMessage({ ...submit, recoveredQueueId: "paused" })).toThrow(/原会话/);
  expect(() => host.submitMessage({ ...override, recoveredQueueId: "paused" })).toThrow(/新主聊天/);
  expect(() => host.submitMessage({ ...override, continueFromTurnId: "interrupted" })).toThrow(
    /继续请求/,
  );
  const local = await host.startLocalChat();
  await host.getConversationHistory({ workspacePath: local.path });
  expect(() => host.submitMessage({ ...override, workspacePath: local.path })).toThrow(/新主聊天/);
  expect(openAppServer).not.toHaveBeenCalled();
});

test("requires the registered project store, not just a selected directory", async () => {
  const { host, submit } = await setup(false);
  expect(() => host.submitMessage({ ...submit, agentsConcurrencyLimit: 2 })).toThrow(/新主聊天/);
  expect(openAppServer).not.toHaveBeenCalled();
});

test("does not dispatch an injected override from the queue or sidechat", async () => {
  const { host, events, submit } = await setup();
  const main = mockEngine(submit.workspacePath, { complete: false });
  host.submitMessage(submit);
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({
        event: { type: "turn", threadId: "thread", turnId: "turn-1" },
      }),
    ),
  );
  const queued = {
    workspacePath: submit.workspacePath,
    requestId: submit.requestId,
    threadId: "thread",
    turnId: "turn-1",
    queuedRequestId: "queued",
    text: "queued fixture",
    agentsConcurrencyLimit: 4,
  };
  host.queueMessage(queued);
  main.finish("turn-1");
  await vi.waitFor(() =>
    expect(events).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "queued",
        event: expect.objectContaining({ type: "completed" }),
      }),
    ),
  );
  expect(main.request.mock.calls.map(([method]) => method)).toEqual([
    "thread/start",
    "turn/start",
    "turn/start",
  ]);
  for (const [, params] of main.request.mock.calls) expect(params).not.toHaveProperty("config");

  const side = mockEngine(submit.workspacePath, { threadId: "side" });
  const sidePayload = {
    workspacePath: submit.workspacePath,
    text: "side fixture",
    agentsConcurrencyLimit: 4,
  };
  await host.sendSideChat(sidePayload);
  expect(side.request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start"]);
  expect(side.request.mock.calls[0]![1]).not.toHaveProperty("config");
});

test("the retired opt-in never injects a limit; old managed roots remain protected", async () => {
  vi.stubEnv("CODEXBUN_ROOT_BUDGET_UNITS", "45");
  try {
    const { host, events, submit } = await setup();
    const restarted = createThreadStore(join(root, "index"));
    const id = "22222222-2222-4222-8222-222222222222";
    const methods: string[] = [];
    vi.mocked(openAppServer).mockImplementationOnce(async (options) => ({
      close: vi.fn(async () => {}),
      request: async (method, params) => {
        methods.push(method);

        if (method === "thread/start") {
          expect(params).not.toHaveProperty("config");
          const r = readOnlyReceipt(id, submit.workspacePath);
          return {
            ...r,
            thread: {
              ...r.thread,
              cliVersion: "0.172.0",
              sessionId: id,
              parentThreadId: null,
              ephemeral: false,
            },
          };
        }
        if (method !== "turn/start") throw new Error(`Unexpected method: ${method}`);
        expect(restarted.managedBudgets.exists()).toBe(false);
        const second = methods.filter((entry) => entry === "turn/start").length === 2;
        const turn = second
          ? {
              id: "t2",
              status: "failed",
              error: { message: "budget reached", codexErrorInfo: "sessionBudgetExceeded" },
            }
          : { id: "t", status: "completed" };
        options.onNotification?.({ method: "turn/completed", params: { threadId: id, turn } });
        return { turn: { id: turn.id } };
      },
    }));
    host.submitMessage(submit);
    await vi.waitFor(() => expect(events.mock.lastCall?.[0].event.type).toBe("completed"));
    expect(methods).toEqual(["thread/start", "turn/start"]);
    host.submitMessage({ ...submit, requestId: "second", expectedThreadId: id });
    await vi.waitFor(() =>
      expect(events.mock.lastCall?.[0].event).toMatchObject({
        type: "error",
        message: expect.stringContaining("共享预算已用尽"),
      }),
    );
    expect(methods.filter((entry) => entry === "turn/start")).toHaveLength(2);
    vi.stubEnv("CODEXBUN_ROOT_BUDGET_UNITS", undefined);
    const markerDir = join(root, "index", "managed-rollout-roots");
    mkdirSync(markerDir);
    writeFileSync(join(markerDir, createHash("sha256").update(id).digest("hex")), "");
    const registry = restarted.managedBudgets;
    expect(registry.exists()).toBe(true);
    expect(() =>
      registry.checkOwner({ id: "grandchild", sessionId: id, parentThreadId: "child" }),
    ).toThrow(/共享预算/u);
    expect(() => registry.checkOwner({ id: "missing-owner" })).toThrow(/预算根/u);
    expect(() => registry.checkOwner({ id: "other", sessionId: "other" })).not.toThrow();
    await host.close();
    const revivedEvents = vi.fn<(notice: DesktopConversationEvent) => void>();
    const revived = createWindowWorkspace(
      async () => [submit.workspacePath],
      { onEvent: vi.fn() },
      revivedEvents,
      restarted,
    );
    closeWorkspace = () => revived.close();
    vi.mocked(openAppServer).mockResolvedValue({
      close: async () => {},
      request: vi.fn(async (method) => {
        if (method !== "thread/read") throw new Error(`Unexpected restart request: ${method}`);
        return {
          thread: { id, cwd: submit.workspacePath, ephemeral: false, archived: false, turns: [] },
        };
      }),
    });
    await revived.getConversationHistory({ workspacePath: submit.workspacePath });
    const before = vi.mocked(openAppServer).mock.calls.length;
    revived.submitMessage({ ...submit, expectedThreadId: id, requestId: "after-restart" });
    await vi.waitFor(() =>
      expect(revivedEvents.mock.lastCall?.[0].event).toMatchObject({
        type: "error",
        message: expect.stringMatching(/共享预算/u),
      }),
    );
    expect(openAppServer).toHaveBeenCalledTimes(before);
  } finally {
    vi.stubEnv("CODEXBUN_ROOT_BUDGET_UNITS", undefined);
  }
});

test("usage snapshots are scoped, validated and never control the conversation", async () => {
  const observe = vi.fn().mockRejectedValueOnce(new Error("offline sink"));
  const latency = vi.fn();
  const { host, events, submit } = await setup(true, observe, latency);
  const engine = mockEngine(submit.workspacePath, { complete: false, withModel: true });
  host.submitMessage(submit);
  await vi.waitFor(() => expect(engine.request.mock.calls.at(-1)?.[0]).toBe("turn/start"));
  const notify = vi.mocked(openAppServer).mock.calls.at(-1)![0].onNotification;
  const last = {
    totalTokens: 10,
    inputTokens: 7,
    cachedInputTokens: 2,
    cacheWriteInputTokens: 0,
    outputTokens: 3,
    reasoningOutputTokens: 1,
  };
  const total = { ...last, totalTokens: 20, inputTokens: 14, outputTokens: 6 };
  const send = (threadId: string, counts: unknown) =>
    notify({
      method: "thread/tokenUsage/updated",
      params: { threadId, turnId: "turn-1", tokenUsage: { total, last: counts } },
    });
  const delta = (text: string) =>
    notify({
      method: "item/agentMessage/delta",
      params: { threadId: "thread", turnId: "turn-1", itemId: "reply", delta: text },
    });
  delta(" ");
  expect(latency).not.toHaveBeenCalled();
  delta("Hello");
  delta(" there");
  expect(latency).toHaveBeenCalledExactlyOnceWith("thread", "turn-1", expect.any(Number));
  notify({
    method: "thread/tokenUsage/updated",
    params: { threadId: "thread", turnId: "older-replayed-turn", tokenUsage: { total, last } },
  });
  send("other", last);
  send("thread", { ...last, totalTokens: -1 });
  notify({
    method: "model/rerouted",
    params: { threadId: "thread", turnId: "turn-1", toModel: "fallback" },
  });
  send("thread", { ...last, text: "not telemetry" });
  await vi.waitFor(() =>
    expect(observe).toHaveBeenCalledExactlyOnceWith({
      threadId: "thread",
      turnId: "turn-1",
      total,
      last,
      identity: { provider: "fixture", model: "fallback" },
    }),
  );
  engine.finish("turn-1");
  await vi.waitFor(() => expect(events.mock.lastCall?.[0].event.type).toBe("completed"));
  expect(engine.request.mock.calls.map(([method]) => method)).toEqual([
    "thread/start",
    "turn/start",
  ]);
});
