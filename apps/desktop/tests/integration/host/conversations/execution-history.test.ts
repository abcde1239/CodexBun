import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createHistoryConnections } from "@host/codex/client/historyConnections.ts";
import type { ExecutionObservation } from "@host/orchestration/execution/observation.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createWorkspaceNavigation } from "@host/workspace/lanes/workspaceNavigation.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createMainChatExecution } from "@host/workspace/turns/mainChatExecution.ts";
import { createTurnCommands } from "@host/workspace/turns/turnCommands.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

test("projects only the head and requested page, and reopens with history facts alone", async () => {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-execution-history-")));
  const workspacePath = join(root, "project");
  mkdirSync(workspacePath);
  const registry = join(root, "registry");
  const threadId = "0198eb48-8953-7f24-9acc-000000000021";
  const turnId = "live-turn";
  const olderId = "earlier-turn";
  const child = "0198eb48-8953-7f24-9acc-000000000022";
  const unconfirmed = "0198eb48-8953-7f24-9acc-000000000023";
  const route = { workspacePath, requestId: "private-request" };
  const observations: ExecutionObservation[] = [];
  const observe = (observation: ExecutionObservation) => {
    observations.push(observation);
    if (observation.kind === "accepted") throw new Error("diagnostics unavailable");
  };
  const historyConnections = createHistoryConnections();
  const createLane = () =>
    createWorkspaceRuntime(
      async () => [workspacePath],
      {
        onEvent() {},
        historyConnections,
        readExecutionObserver: () => observe,
      },
      undefined,
      createThreadStore(registry),
    );
  const lane = createLane();
  let reopened: ReturnType<typeof createLane> | undefined;
  let transport: Parameters<typeof openAppServer>[0] | undefined;
  const meta = {
    id: threadId,
    source: "cli",
    cwd: workspacePath,
    ephemeral: false,
    updatedAt: 1234,
    status: { type: "notLoaded" },
    archived: false,
  };
  const historyTurn = (id: string, durationMs?: number) => ({
    id,
    status: "completed",
    durationMs,
    items: [
      { type: "agentMessage", id: "answer", text: "private-output" },
      ...(id !== olderId
        ? []
        : [
            { type: "subAgentActivity", kind: "started", id: "spawn", agentThreadId: child },
            { type: "subAgentActivity", kind: "started", id: "other", agentThreadId: unconfirmed },
            { type: "subAgentActivity", kind: "completed", id: "result", agentThreadId: child },
          ]),
    ],
    itemsView: "full",
  });
  const request = vi.fn(
    async (
      method: string,
      params?: { cursor?: unknown; limit?: unknown },
    ): Promise<Packet["result"]> => {
      switch (method) {
        case "thread/start":
          return readOnlyReceipt(threadId, workspacePath);
        case "turn/start":
          return { turn: { id: turnId } };
        case "thread/list":
          return { data: [meta], nextCursor: null };
        case "thread/read":
          expect(params).toMatchObject({ threadId, includeTurns: false });
          return { thread: { ...meta, turns: [] } };
        case "thread/turns/list":
          expect(params).toMatchObject({ threadId, itemsView: "full", sortDirection: "desc" });
          return params?.cursor
            ? { data: [historyTurn(olderId, 25)], nextCursor: null }
            : { data: [historyTurn(turnId)], nextCursor: "server-cursor" };
        default:
          throw Error(`Unexpected engine request ${method}`);
      }
    },
  );
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    if (options.conversation) transport = options;
    return { request, async close() {} };
  });
  const scope = { workspacePath, threadId, turnId };
  const historyCalls = () =>
    request.mock.calls.filter(([method]) => method === "thread/turns/list");
  try {
    const view = createWorkspaceNavigation(lane);
    await view.selectWorkspace();
    await view.getConversationHistory({ workspacePath });
    createTurnCommands(lane, createMainChatExecution(lane)).submitMessage({
      ...route,
      text: "private-prompt",
    });
    await vi.waitFor(() => expect(lane.state.active?.turnId).toBe(turnId));
    expect(transport).toBeDefined();
    transport!.onNotification({
      method: "item/agentMessage/delta",
      params: { threadId, turnId, itemId: "answer", delta: "private-output" },
    });
    const activity = (kind: "started" | "completed", id: string, agentThreadId: string) =>
      transport!.onNotification({
        method: "item/completed",
        params: { threadId, turnId, item: { type: "subAgentActivity", kind, id, agentThreadId } },
      });
    activity("started", "spawn-a", child);
    activity("started", "spawn-b", unconfirmed);
    activity("completed", "answer", unconfirmed);
    expect(lane.readLoadedExecution(scope)?.host.references?.[1].status).toBe("unknown");
    activity("completed", "result-1", child.toUpperCase());
    expect(lane.readLoadedExecution(scope)?.host.references?.[0].status).toBe("closed");
    activity("completed", "result-1", child);
    activity("completed", "result-1", unconfirmed);
    const children = [
      { kind: "child", id: child, status: "closed", itemId: "result-1" },
      { kind: "child", id: unconfirmed, status: "unknown" },
    ];
    expect(lane.readLoadedExecution(scope)?.host.references).toStrictEqual(children);
    transport!.onNotification({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed", durationMs: 17 } },
    });
    await vi.waitFor(() => expect(lane.state.active).toBeUndefined());
    expect(request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
    expect(historyCalls()).toHaveLength(0);
    expect(observations.filter(({ kind }) => kind === "accepted")).toHaveLength(1);
    expect(observations.find(({ kind }) => kind === "terminal")).toMatchObject({
      outcome: "completed",
      durationMs: 17,
      traceKey: expect.any(Number),
    });
    expect(JSON.stringify(observations)).not.toMatch(/private-|live-turn|0198eb48/);
    await lane.release({ refreshingHistory: true });

    const [head] = await view.getConversationHistory({ workspacePath });
    expect(head).toMatchObject({
      turnId,
      status: "unknown",
      historyBefore: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(head.durationMs).toBeUndefined();
    expect(head).toBe(lane.state.viewedThread?.turns?.[0]);
    expect(lane.readLoadedExecution(scope)).toMatchObject({
      host: { requestId: route.requestId, references: children },
      turn: {
        id: turnId,
        status: "completed",
        durationMs: 17,
        items: [
          { type: "agentMessage", id: "answer" },
          { type: "subAgentActivity", id: "result-1" },
        ],
      },
    });
    expect(lane.readLoadedExecution({ ...scope, turnId: olderId })).toBeUndefined();
    expect(historyCalls().map(([, params]) => params?.limit)).toEqual([1]);

    const older = await view.getConversationSnapshot({
      workspacePath,
      earlier: { threadId, before: head.historyBefore!, limit: 3 },
    });
    expect(older).toMatchObject([
      {
        turnId: olderId,
        durationMs: 25,
        events: [
          { type: "message" },
          { type: "childThreadsCreated" },
          { type: "childThreadsCreated" },
        ],
      },
    ]);
    expect(lane.readLoadedExecution({ ...scope, turnId: olderId })).toStrictEqual({
      threadId,
      turn: {
        id: olderId,
        status: "completed",
        durationMs: 25,
        items: [
          { type: "agentMessage", id: "answer" },
          { type: "subAgentActivity", id: "result" },
        ],
      },
      host: {
        workspacePath,
        references: [
          { kind: "child", id: child, status: "closed", itemId: "result" },
          { kind: "child", id: unconfirmed, status: "unknown" },
        ],
      },
    });
    expect(historyCalls().map(([, params]) => [params?.limit, params?.cursor])).toEqual([
      [1, undefined],
      [3, "server-cursor"],
    ]);

    await lane.close();
    reopened = createLane();
    const reopenedView = createWorkspaceNavigation(reopened);
    await reopenedView.selectWorkspace();
    const [reopenedHead] = await reopenedView.getConversationHistory({ workspacePath });
    expect(reopenedHead.status).toBe("unknown");
    expect(reopenedHead.durationMs).toBeUndefined();
    const after = reopened.readLoadedExecution(scope);
    expect(after).toStrictEqual({
      threadId,
      turn: { id: turnId, durationMs: null, items: [{ type: "agentMessage", id: "answer" }] },
      host: { workspacePath, unconfirmed: "unknown" },
    });
    expect(historyCalls().map(([, params]) => params?.limit)).toEqual([1, 3, 1]);
  } finally {
    await reopened?.close();
    await lane.close();
    await historyConnections.close();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
