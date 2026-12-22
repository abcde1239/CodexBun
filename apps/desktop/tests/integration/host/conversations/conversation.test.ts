import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openConversation } from "@host/codex/client/conversation.ts";
import type { SendPolicy } from "@host/codex/threads/threadPolicy.ts";
import { themeToolSpec, createAgentThemeTool } from "@host/tools/themes/agentThemeTool";
import { wallpaperThemes } from "@host/tools/themes/wallpaperThemes";
import { nativeSpec as computerSpec } from "@host/tools/computer/nativeProtocol.ts";
import { browserSpec } from "@host/tools/browser/createBrowserAutomation.ts";
import { unavailableDesktopTool } from "@host/codex/turns/desktopToolProtocol.ts";
import {
  ComputerObservation,
  type DesktopToolRequest,
  type DesktopTools,
} from "@host/platform/toolContract.ts";
import type { ComposerFileAttachment } from "@shared/composer/attachmentInput.ts";
import type { ConversationEvent, DecideFileApproval } from "@shared/conversation/conversation.ts";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createHistoryConnections } from "@host/codex/client/historyConnections.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import {
  browserAvailabilityContext,
  conversationInstructions,
} from "@host/workspace/turns/conversationInstructions.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { revertForEdit } from "@host/codex/turns/editResend.ts";
import { readStagedDocumentPreview } from "@host/codex/turns/stagedDocument.ts";
import {
  composerAttachmentHistoryPath,
  composerAttachmentHistoryText,
  stageComposerAttachments,
} from "@host/codex/turns/composerAttachments.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

type ServerCallbacks = Pick<
  Parameters<typeof openAppServer>[0],
  "onNotification" | "onDisconnect" | "onFileApproval" | "onDesktopToolCall"
>;

const threadId = "thread-1";
const workspace = resolve(".");

async function openSession(
  startTurn: (callbacks: ServerCallbacks) => Promise<{ turn: { id: string } }>,
  enableFileApprovals = false,
  onRecoveryPacket?: (packet: Packet) => void,
  desktopTools?: DesktopTools,
  resumeThreadId?: string,
  computerTool?: DesktopTools,
  computerOptions?: {
    selected: boolean;
    mode: SendPolicy;
    selectedComputerContext?: (tools: ReadonlySet<string>) => string | undefined;
  },
) {
  let callbacks!: ServerCallbacks;
  const close = vi.fn(async () => {});
  const request = vi.fn(async (method: string, _params: unknown, _signal?: AbortSignal) => {
    if (method === "thread/start") return readOnlyReceipt(threadId, workspace);
    if (method === "thread/resume")
      return {
        ...readOnlyReceipt(threadId, workspace),
        ...(computerOptions?.mode === "full-access" && { sandbox: { type: "dangerFullAccess" } }),
        ...((computerOptions?.mode === "request-approval" ||
          computerOptions?.mode === "auto-review") && {
          approvalPolicy: "on-request",
          approvalsReviewer: computerOptions.mode === "auto-review" ? "auto_review" : "user",
          sandbox: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
        }),
        thread: { id: threadId, cwd: workspace, turns: [] },
      };
    if (method === "turn/start" || method === "review/start") return startTurn(callbacks);
    if (method === "turn/interrupt") return {};
    throw new Error(`Unexpected request ${method}`);
  });
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async (options: ServerCallbacks) => {
      callbacks = options;
      return { request, close };
    });
  const onEvent = vi.fn();
  const session = await openConversation({
    binary: resolve("codex.exe"),
    workspace,
    onEvent,
    enableFileApprovals,
    onRecoveryPacket,
    desktopTools,
    computerTool,
    ...(computerOptions && {
      instructions: {
        ...conversationInstructions,
        selectedComputerContext: computerOptions.selectedComputerContext,
      },
      mode: computerOptions.mode,
      fullAccessAvailable: () => true,
      computerSelected: () => computerOptions.selected,
    }),
    resumeThreadId,
  });
  return { callbacks, close, request, onEvent, session };
}

test.each([false, true])(
  "disables other GUI tools, computer selected: %s",
  async (computerSelected) => {
    const windows = "windows-desktop@codexbun-local";
    const builtin = "computer-use@openai-bundled";
    const request = vi.fn(async (_method: string, _params: unknown) => ({
      ...readOnlyReceipt(threadId, workspace),
      sandbox: { type: "dangerFullAccess" },
    }));
    vi.mocked(openAppServer)
      .mockReset()
      .mockResolvedValue({
        request,
        close: async () => {},
        guiPlugins: [windows, builtin],
        guiServers: ["cua_repl"],
      });
    const opening = openConversation({
      binary: resolve("codex.exe"),
      workspace,
      onEvent: vi.fn(),
      mode: "full-access",
      fullAccessAvailable: () => true,
      computerSelected: () => computerSelected,
    });
    const session = await opening;
    const config = (request.mock.calls[0]![1] as { config: Record<string, boolean> }).config;
    expect(config[`plugins.${builtin}.enabled`]).toBe(false);
    expect(config["mcp_servers.cua_repl.enabled"]).toBe(false);
    expect(config[`plugins.${windows}.enabled`]).toBe(false);
    await session.close();
  },
);

const desktopSpec = {
  name: "list_projects",
  description: "List desktop projects",
  inputSchema: { type: "object", properties: {} },
};

test("reentrant and later session closes join the same transport shutdown", async () => {
  const { session, close } = await openSession(async () => ({ turn: { id: "unused" } }));
  const stopped = Promise.withResolvers<void>();
  let reentrant: Promise<void> | undefined;
  close.mockImplementationOnce(() => {
    reentrant = session.close();
    return stopped.promise;
  });
  const closing = session.close();
  expect(reentrant).toBe(closing);
  expect(close).toHaveBeenCalledOnce();
  stopped.resolve();
  await closing;
  expect(session.close()).toBe(closing);
});

test("an open full-access connection checks the live host policy before each wire turn", async () => {
  let enabled = true;
  const request = vi.fn(async (method: string) => {
    if (method === "thread/start")
      return { ...readOnlyReceipt(threadId, workspace), sandbox: { type: "dangerFullAccess" } };
    throw new Error("unexpected wire request");
  });
  vi.mocked(openAppServer).mockResolvedValueOnce({ request, close: vi.fn() });
  const session = await openConversation({
    binary: resolve("codex.exe"),
    workspace,
    mode: "full-access",
    onEvent: vi.fn(),
    fullAccessAvailable: () => enabled,
  });
  try {
    enabled = false;
    await expect(session.sendMessage("blocked")).rejects.toThrow("已关闭完全访问");
    await expect(session.sendMessage("still blocked")).rejects.toThrow("已关闭完全访问");
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start"]);
  } finally {
    await session.close();
  }
});

test("starts a dedicated inline review and projects its exact result without a normal turn start", async () => {
  const turnId = "review-turn";
  const { session, request, onEvent } = await openSession(async ({ onNotification }) => {
    onNotification({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: { id: "review-result", type: "exitedReviewMode", review: "发现一个问题" },
      },
    });
    onNotification(completed(turnId));
    return { reviewThreadId: threadId, turn: { id: turnId } };
  });
  await session.sendMessage("审查未提交更改", undefined, {
    review: { type: "uncommittedChanges" },
  });
  expect(request).toHaveBeenLastCalledWith("review/start", {
    threadId,
    target: { type: "uncommittedChanges" },
    delivery: "inline",
  });
  expect(request.mock.calls.some(([method]) => method === "turn/start")).toBe(false);
  expect(onEvent).toHaveBeenCalledWith(
    expect.objectContaining({ type: "toolDetail", toolType: "review", text: "发现一个问题" }),
  );
  await session.close();
});

test("registers flat desktop tools, defers early calls until the receipt and deduplicates by call ID", async () => {
  const receipt = Promise.withResolvers<{ turn: { id: string } }>();
  const call = vi.fn<DesktopTools["call"]>(async () => ({ projects: [] }));
  const { callbacks, session, request } = await openSession(
    () => receipt.promise,
    false,
    undefined,
    { specs: [desktopSpec], call },
  );
  const invoke = callbacks.onDesktopToolCall!;
  expect(request.mock.calls[0]).toMatchObject([
    "thread/start",
    { dynamicTools: [{ ...desktopSpec, type: "function" }] },
  ]);
  const params = {
    threadId,
    turnId: "turn-desktop",
    callId: "call-1",
    namespace: null,
    tool: desktopSpec.name,
    arguments: {},
  };
  const signal = new AbortController().signal;
  await expect(invoke(params, signal)).resolves.toBe(unavailableDesktopTool);
  const sending = session.sendMessage("fixture");
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith("turn/start", expect.anything()));
  const first = invoke(params, signal);
  const duplicate = invoke(params, signal);
  const foreign = invoke({ ...params, turnId: "other" }, signal);
  expect(call).not.toHaveBeenCalled();
  receipt.resolve({ turn: { id: params.turnId } });
  const success = {
    success: true,
    contentItems: [{ type: "inputText", text: '{"projects":[]}' }],
  };
  await expect(Promise.all([first, duplicate, foreign])).resolves.toEqual([
    success,
    success,
    unavailableDesktopTool,
  ]);
  for (const invalid of [
    { ...params, threadId: "other" },
    { ...params, namespace: "foreign" },
    { ...params, tool: "unregistered" },
    { ...params, arguments: { changed: true } },
    { ...params, callId: "oversize", arguments: "a".repeat(16_385) },
  ])
    await expect(invoke(invalid, signal)).resolves.toBe(unavailableDesktopTool);
  expect(call).toHaveBeenCalledExactlyOnceWith(
    {
      name: desktopSpec.name,
      arguments: {},
      threadId,
      turnId: params.turnId,
      callId: "call-1",
      enableDispatchTracking: expect.any(Function),
      markDispatched: expect.any(Function),
    },
    expect.any(AbortSignal),
  );
  callbacks.onNotification(completed(params.turnId));
  await sending;
  await expect(invoke(params, signal)).resolves.toBe(unavailableDesktopTool);
  await session.close();
});

test("a chat image feeds only the built-in theme tool, and later turns refine the same theme with independent transparency", async () => {
  const root = await mkdtemp(join(tmpdir(), "codexbun-agent-theme-"));
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jM1sAAAAASUVORK5CYII=";
  const sample = vi.fn(async () => ["#443355", "#2244cc"]);
  const apply = vi.fn(async () => true);
  const tool = createAgentThemeTool(root, sample, apply);
  const store = wallpaperThemes(root);
  let turn = 0;
  const { callbacks, session, request } = await openSession(
    async () => ({ turn: { id: `theme-${++turn}` } }),
    false,
    undefined,
    { specs: [themeToolSpec], call: tool },
  );
  const signal = new AbortController().signal;
  const invoke = async (callId: string, args: unknown) =>
    callbacks.onDesktopToolCall!(
      { threadId, turnId: `theme-${turn}`, tool: "theme_create", callId, arguments: args },
      signal,
    );
  try {
    expect(request.mock.calls[0]?.[1]).toMatchObject({ dynamicTools: [{ name: "theme_create" }] });
    const first = session.sendMessage("@theme-create", [image]);
    await vi.waitFor(() => expect(turn).toBe(1));
    const result = await invoke("create", {
      action: "create",
      name: "暮色",
      transparency: { sidebar: 30, reading: 0, overlay: 100 },
      warmth: 1,
    });
    expect(result.success).toBe(true);
    expect(JSON.stringify(result)).not.toContain("base64");
    expect(sample).toHaveBeenCalledExactlyOnceWith(image);
    callbacks.onNotification(completed("theme-1"));
    await first;
    const [{ id }] = await store.list();
    const saved = await store.read(id);
    expect(saved.image).toBeUndefined();
    expect(saved.settings).toMatchObject({
      sidebarOpacity: 70,
      readingOpacity: 100,
      overlayOpacity: 0,
    });
    const second = session.sendMessage("再把输入框设成 45% 透明");
    await vi.waitFor(() => expect(turn).toBe(2));
    expect(
      (await invoke("bad", { action: "update", name: "错误", transparency: { sidebar: 101 } }))
        .success,
    ).toBe(false);
    expect(
      (
        await invoke("update", {
          action: "update",
          transparency: {
            composer: 45,
            projectList: 10,
            listRow: 5,
            topbar: 47,
            wallpaper: 20,
            chatWallpaper: 60,
          },
        })
      ).success,
    ).toBe(true);
    expect((await store.read(id)).settings).toEqual({
      ...saved.settings,
      composerOpacity: 55,
      projectListOpacity: 90,
      listRowOpacity: 95,
      topbarOpacity: 53,
      wallpaperOpacity: 80,
      chatWallpaperOpacity: 40,
    });
    expect(await store.list()).toHaveLength(1);
    expect(apply.mock.calls).toEqual([[id], [id]]);
    const reopened = createAgentThemeTool(root, sample, apply);
    const inspect = {
      name: "theme_create",
      threadId,
      turnId: "next",
      callId: "read",
      arguments: { action: "inspect" },
    };
    expect(await reopened(inspect, signal)).toMatchObject({
      current: { name: "暮色", tuning: { warmth: 1 }, transparency: { sidebar: 30, composer: 45 } },
    });
    expect(await reopened({ ...inspect, threadId: "other" }, signal)).toMatchObject({
      current: null,
    });
    await expect(
      reopened(
        { ...inspect, threadId: "other", arguments: { action: "update", name: "跨会话" } },
        signal,
      ),
    ).rejects.toMatchObject({ code: "theme_required" });
    await store.remove(id);
    expect(await reopened(inspect, signal)).toMatchObject({ current: null });
    await expect(
      reopened({ ...inspect, arguments: { action: "update", name: "已删除" } }, signal),
    ).rejects.toMatchObject({ code: "theme_required" });
    expect(await store.list()).toHaveLength(0);
    callbacks.onNotification(completed("theme-2"));
    await second;
  } finally {
    await session.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("resume leaves stored specs untouched and interrupt aborts running desktop work", async () => {
  const call = vi.fn<DesktopTools["call"]>(() => new Promise(() => {}));
  const { callbacks, session, request } = await openSession(
    async () => ({ turn: { id: "restored-turn" } }),
    false,
    undefined,
    { specs: [desktopSpec], call },
    threadId,
  );
  expect(request.mock.calls[0]?.[0]).toBe("thread/resume");
  expect(request.mock.calls[0]?.[1]).not.toHaveProperty("dynamicTools");
  const sending = session.sendMessage("fixture");
  const route = { threadId, turnId: "restored-turn" };
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith("turn/start", expect.anything()));
  const pending = callbacks.onDesktopToolCall!(
    { ...route, namespace: null, callId: "active", tool: desktopSpec.name, arguments: null },
    new AbortController().signal,
  );
  await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
  await session.interruptTurn(route);
  expect(call.mock.calls[0]?.[1].aborted).toBe(true);
  await expect(pending).resolves.toBe(unavailableDesktopTool);
  callbacks.onNotification(completed(route.turnId, "interrupted"));
  await sending;
  await session.close();
});

function completed(turnId: string, status = "completed", durationMs?: unknown) {
  return {
    method: "turn/completed",
    params: {
      threadId,
      turn: { id: turnId, status, ...(durationMs === undefined ? {} : { durationMs }) },
    },
  };
}

function contextUsageUpdate(turnId: string, used: number, modelContextWindow = 200) {
  return {
    method: "thread/tokenUsage/updated",
    params: {
      threadId,
      turnId,
      tokenUsage: {
        last: { totalTokens: used },
        total: { totalTokens: 10_000 },
        modelContextWindow,
      },
    },
  };
}

test("projects early context counts on the owned terminal only, even without a usage observer", async () => {
  let turnNumber = 0;
  const { session, callbacks, onEvent } = await openSession(async ({ onNotification }) => {
    const turnId = `turn-${++turnNumber}`;
    if (turnNumber === 1) {
      onNotification(contextUsageUpdate(turnId, 90));
      onNotification(contextUsageUpdate(turnId, 70, 160));
      onNotification(contextUsageUpdate("from-resume", 130));
      const foreign = contextUsageUpdate(turnId, 125);
      onNotification({ ...foreign, params: { ...foreign.params, threadId: "foreign" } });
    } else {
      onNotification(contextUsageUpdate("turn-1", 140));
    }
    onNotification(completed(turnId, turnNumber === 1 ? "interrupted" : "completed"));
    onNotification(contextUsageUpdate(turnId, 150));
    return { turn: { id: turnId } };
  });
  callbacks.onNotification(contextUsageUpdate("from-resume", 120));
  await session.sendMessage("first");
  callbacks.onNotification(contextUsageUpdate("turn-1", 170));
  await session.sendMessage("second");
  await session.close();
  expect(onEvent.mock.calls.map(([event]) => event)).toStrictEqual([
    { type: "thread", threadId },
    { type: "turn", threadId, turnId: "turn-1" },
    { type: "interrupted", threadId, turnId: "turn-1", contextUsage: { used: 70, window: 160 } },
    { type: "turn", threadId, turnId: "turn-2" },
    { type: "completed", threadId, turnId: "turn-2" },
  ]);
});

test("omits a possibly stale early count when the pre-receipt buffer overflows", async () => {
  const turnId = "turn-1";
  const { session, onEvent } = await openSession(async ({ onNotification }) => {
    for (let used = 0; used < 140; used++) onNotification(contextUsageUpdate(turnId, used));
    onNotification(completed(turnId));
    return { turn: { id: turnId } };
  });
  await session.sendMessage("fixture turn");
  expect(onEvent).toHaveBeenLastCalledWith({ type: "completed", threadId, turnId });
  await session.close();
});

test.each([
  { total: { totalTokens: 255 }, modelContextWindow: 200 },
  { last: { totalTokens: 98 } },
  { last: { totalTokens: "98" }, modelContextWindow: 200 },
  { last: { totalTokens: -1 }, modelContextWindow: 200 },
  { last: { totalTokens: 1.25 }, modelContextWindow: 200 },
  { last: { totalTokens: 98 }, modelContextWindow: 0 },
  { last: { totalTokens: 98 }, modelContextWindow: Number.MAX_SAFE_INTEGER + 1 },
])("omits the context count for a malformed latest packet: %j", async (tokenUsage) => {
  const turnId = "turn-1";
  const { session, onEvent } = await openSession(async ({ onNotification }) => {
    const packet = contextUsageUpdate(turnId, 80);
    onNotification(packet);
    onNotification({ ...packet, params: { ...packet.params, tokenUsage } });
    onNotification(completed(turnId));
    return { turn: { id: turnId } };
  });
  await session.sendMessage("fixture");
  expect(onEvent).toHaveBeenLastCalledWith({ type: "completed", threadId, turnId });
  await session.close();
});

test.each([true, false])(
  "does not use a pre-compaction count; recomputed: %s",
  async (recomputed) => {
    const turnId = "turn-1";
    const route = { threadId, turnId };
    const { session, callbacks, onEvent } = await openSession(async () => ({
      turn: { id: turnId },
    }));
    const sending = session.sendMessage("fixture turn");
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", ...route }));
    const item = { id: "compact", type: "contextCompaction" };
    callbacks.onNotification(contextUsageUpdate(turnId, 190));
    callbacks.onNotification({ method: "item/started", params: { ...route, item } });
    if (recomputed) callbacks.onNotification(contextUsageUpdate(turnId, 0));
    callbacks.onNotification({ method: "item/completed", params: { ...route, item } });
    callbacks.onNotification(completed(turnId));
    await sending;
    expect(onEvent).toHaveBeenLastCalledWith({
      type: "completed",
      ...route,
      ...(recomputed && { contextUsage: { used: 0, window: 200 } }),
    });
    await session.close();
  },
);

test("two independent sends reuse one thread and deliver early events to their matching turns", async () => {
  let turnNumber = 0;
  const { session, onEvent, request, close } = await openSession(async ({ onNotification }) => {
    const turnId = `turn-${++turnNumber}`;
    const params = { threadId, turnId, itemId: `item-${turnNumber}` };
    onNotification(completed("unrelated-turn"));
    onNotification({
      method: "item/agentMessage/delta",
      params: { ...params, threadId: "other", delta: "foreign" },
    });
    onNotification({ method: "item/agentMessage/delta", params: { ...params, delta: "Hi" } });
    onNotification({
      method: "item/completed",
      params: { ...params, item: { id: params.itemId, type: "agentMessage", text: "Hi!" } },
    });
    onNotification(completed(turnId, "completed", turnNumber === 1 ? 1250 : undefined));
    return { turn: { id: turnId } };
  });
  expect(session.threadId).toBe(threadId);
  expect(session.history).toEqual([]);
  await session.sendMessage("first question");
  expect(close).not.toHaveBeenCalled();
  await session.sendMessage("follow-up question");
  await session.close();

  expect(openAppServer).toHaveBeenCalledTimes(1);
  expect(request.mock.calls.map(([method]) => method)).toEqual([
    "thread/start",
    "turn/start",
    "turn/start",
  ]);
  expect(request).toHaveBeenCalledWith("thread/start", expect.objectContaining({ cwd: workspace }));
  expect(request.mock.calls[0]?.[1]).not.toHaveProperty("experimentalRawEvents");
  for (const [index, text] of ["first question", "follow-up question"].entries()) {
    expect(request.mock.calls[index + 1]?.[1]).toMatchObject({
      threadId,
      input: [{ type: "text", text }],
    });
  }
  expect(onEvent.mock.calls.map(([event]) => event)).toStrictEqual([
    { type: "thread", threadId },
    ...["turn-1", "turn-2"].flatMap((turnId, index) => [
      { type: "turn", threadId, turnId },
      { type: "delta", threadId, turnId, itemId: `item-${index + 1}`, text: "Hi" },
      { type: "message", threadId, turnId, itemId: `item-${index + 1}`, text: "Hi!" },
      { type: "completed", threadId, turnId, ...(index === 0 ? { durationMs: 1250 } : {}) },
    ]),
  ]);
  expect(close).toHaveBeenCalledTimes(1);
});

test("early private raw packets are classified once and never enter the conversation replay buffer", async () => {
  const turnId = "turn-raw";
  let expired = false;
  const seen = vi.fn((packet: Packet) => {
    if (packet.method?.startsWith("rawResponse")) expect(expired).toBe(false);
    if (packet.method === "rawResponseItem/completed")
      expect(packet.params?.item?.text).toBe("private raw text");
  });
  const { session, onEvent, request } = await openSession(
    async ({ onNotification }) => {
      for (const method of ["rawResponseItem/completed", "rawResponse/completed"]) {
        onNotification({
          method,
          get params() {
            if (expired) throw new Error("Private packet was retained until turn receipt replay");
            return { threadId, turnId, item: { type: "agentMessage", text: "private raw text" } };
          },
        });
      }
      expired = true;
      onNotification({
        method: "item/completed",
        params: { threadId, turnId, item: { type: "agentMessage", id: "public", text: "Visible" } },
      });
      onNotification(completed(turnId));
      return { turn: { id: turnId } };
    },
    false,
    seen,
  );
  try {
    await session.sendMessage("question");
    expect(request.mock.calls[0]?.[1]).toHaveProperty("experimentalRawEvents", true);
    expect(seen.mock.calls.map(([packet]) => packet.method)).toEqual([
      "rawResponseItem/completed",
      "rawResponse/completed",
      "item/completed",
      "turn/completed",
    ]);
    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
      { type: "thread", threadId },
      { type: "turn", threadId, turnId },
      { type: "message", threadId, turnId, itemId: "public", text: "Visible" },
      { type: "completed", threadId, turnId },
    ]);
  } finally {
    await session.close();
  }
});

test("rejects an overlapping send both before and after the turn ID is known", async () => {
  let acknowledge!: (result: { turn: { id: string } }) => void;
  const pendingStart = new Promise<{ turn: { id: string } }>((resolve) => {
    acknowledge = resolve;
  });
  const { session, callbacks, request, onEvent } = await openSession(() => pendingStart);
  const first = session.sendMessage("first");
  await expect(session.sendMessage("during start")).rejects.toThrow();
  acknowledge({ turn: { id: "turn-1" } });
  await vi.waitFor(() =>
    expect(onEvent).toHaveBeenCalledWith({ type: "turn", threadId, turnId: "turn-1" }),
  );
  await expect(session.sendMessage("while streaming")).rejects.toThrow();
  expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start"]);
  callbacks.onNotification(completed("turn-1"));
  await first;
  await session.close();
});

test("disconnect rejects a turn awaiting completion", async () => {
  const { session, callbacks, onEvent } = await openSession(async () => ({
    turn: { id: "turn-1" },
  }));
  const failed = expect(session.sendMessage("first")).rejects.toThrow("server disconnected");
  await vi.waitFor(() =>
    expect(onEvent).toHaveBeenCalledWith({ type: "turn", threadId, turnId: "turn-1" }),
  );
  callbacks.onDisconnect(new Error("server disconnected"));
  await failed;
  expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: "completed" }));
  await session.close();
});

test("a rejected turn/start releases the send slot for a new submit on the same thread", async () => {
  const start = vi
    .fn<(options: ServerCallbacks) => Promise<{ turn: { id: string } }>>()
    .mockRejectedValueOnce(new Error("turn request refused"))
    .mockImplementationOnce(async ({ onNotification }) => {
      onNotification(completed("retry"));
      return { turn: { id: "retry" } };
    });
  const { session, onEvent } = await openSession(start);
  await expect(session.sendMessage("first")).rejects.toThrow("turn request refused");
  await session.sendMessage("retry");
  expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: "thread", threadId },
    { type: "turn", threadId, turnId: "retry" },
    { type: "completed", threadId, turnId: "retry" },
  ]);
  await session.close();
});

test("routes early and live command packets by thread, turn and item, preserving repeated output", async () => {
  const turnId = "turn-1";
  const route = { threadId, turnId };
  const first = {
    id: "cmd-1",
    type: "commandExecution",
    command: "first",
    cwd: workspace,
    status: "inProgress",
    aggregatedOutput: null,
    exitCode: null,
  } as const;
  const second = { ...first, id: "cmd-2", command: "second", cwd: resolve(workspace, "subdir") };
  const start = { method: "item/started", params: { ...route, item: first } };
  const output = (itemId: string, delta: string) => ({
    method: "item/commandExecution/outputDelta",
    params: { ...route, itemId, delta },
  });
  const { session, callbacks, onEvent } = await openSession(async ({ onNotification }) => {
    onNotification({ ...start, params: { ...start.params, threadId: "other-thread" } });
    onNotification({ ...start, params: { ...start.params, turnId: "other-turn" } });
    onNotification(start);
    onNotification(output(first.id, "repeat\n"));
    onNotification({ method: "item/started", params: { ...route, item: second } });
    return { turn: { id: turnId } };
  });
  const sending = session.sendMessage("run both commands");
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", ...route }));
  const { onNotification } = callbacks;
  const foreign = output(first.id, "foreign");
  onNotification({ ...foreign, params: { ...foreign.params, threadId: "other-thread" } });
  onNotification({ ...foreign, params: { ...foreign.params, turnId: "other-turn" } });
  onNotification(output(second.id, "ok\n"));
  onNotification(output(first.id, "repeat\n"));
  const success = {
    ...second,
    status: "completed",
    aggregatedOutput: "ok\n",
    exitCode: 0,
    durationMs: 9,
  } as const;
  const failure = {
    ...first,
    status: "failed",
    aggregatedOutput: "repeat\nrepeat\nerror\n",
    exitCode: 7,
    durationMs: 12,
  } as const;
  onNotification({ method: "item/completed", params: { ...route, item: success } });
  onNotification({ method: "item/completed", params: { ...route, item: failure } });
  onNotification(completed(turnId));
  await sending;
  await session.close();

  const firstKey = { ...route, itemId: first.id };
  const secondKey = { ...route, itemId: second.id };
  const firstSnapshot = {
    ...firstKey,
    command: first.command,
    cwd: first.cwd,
    status: "inProgress",
    aggregatedOutput: null,
    exitCode: null,
  };
  const secondSnapshot = {
    ...firstSnapshot,
    ...secondKey,
    command: second.command,
    cwd: second.cwd,
  };
  expect(onEvent.mock.calls.map(([event]) => event)).toStrictEqual([
    { type: "thread", threadId },
    { type: "turn", ...route },
    { type: "commandStarted", ...firstSnapshot },
    { type: "commandOutputDelta", ...firstKey, delta: "repeat\n" },
    { type: "commandStarted", ...secondSnapshot },
    { type: "commandOutputDelta", ...secondKey, delta: "ok\n" },
    { type: "commandOutputDelta", ...firstKey, delta: "repeat\n" },
    {
      type: "commandCompleted",
      ...secondSnapshot,
      status: "completed",
      aggregatedOutput: "ok\n",
      exitCode: 0,
    },
    {
      type: "commandCompleted",
      ...firstSnapshot,
      status: "failed",
      aggregatedOutput: "repeat\nrepeat\nerror\n",
      exitCode: 7,
    },
    { type: "completed", ...route },
  ]);
});

test("projects scoped compaction lifecycle and assistant message phases without raw payloads", async () => {
  const turnId = "turn-1";
  const route = { threadId, turnId };
  const { session, callbacks, onEvent } = await openSession(async () => ({ turn: { id: turnId } }));
  const sending = session.sendMessage("fixture turn");
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", ...route }));
  const notify = (method: string, params: Record<string, unknown>) =>
    callbacks.onNotification({ method, params: { ...route, ...params } });
  const item = { type: "contextCompaction", id: "compact", payload: "private summary" };
  notify("item/started", { item });
  notify("item/completed", { item, turnId: "foreign" });
  notify("item/completed", { item });
  notify("thread/compacted", { item });
  notify("item/started", { item: { ...item, id: "unfinished" } });
  notify("item/started", {
    item: { type: "agentMessage", id: "note", phase: "commentary", text: "not a delta" },
  });
  notify("item/agentMessage/delta", { itemId: "note", delta: "Working" });
  notify("item/completed", {
    item: { type: "agentMessage", id: "answer", phase: "final_answer", text: "Done" },
  });
  callbacks.onNotification(completed(turnId));
  await sending;
  await session.close();
  expect(onEvent.mock.calls.map(([event]) => event)).toStrictEqual([
    { type: "thread", threadId },
    { type: "turn", ...route },
    { type: "contextCompaction", ...route, itemId: "compact", status: "running" },
    { type: "contextCompaction", ...route, itemId: "compact", status: "completed" },
    { type: "contextCompaction", ...route, itemId: "unfinished", status: "running" },
    { type: "delta", ...route, itemId: "note", text: "", phase: "commentary" },
    { type: "delta", ...route, itemId: "note", text: "Working" },
    { type: "message", ...route, itemId: "answer", text: "Done", phase: "final_answer" },
    { type: "completed", ...route },
  ]);
});

test("projects bounded MCP detail and dynamic tools only on the active route", async () => {
  const turnId = "turn-1";
  const route = { threadId, turnId };
  const item = {
    type: "mcpToolCall",
    id: "call-1",
    server: "docs-cache.v2",
    tool: "read_index",
    status: "inProgress",
    environmentId: "private-environment",
    arguments: { token: "private-argument" },
    appContext: { private: "private-context" },
    mcpAppResourceUri: "ui://private-resource",
    mcpAppUi: { resourceUri: "ui://private-app" },
    readOnlyHint: false,
    durationMs: 73,
  };
  const start = { method: "item/started", params: { ...route, item } };
  const { session, callbacks, onEvent, request } = await openSession(async ({ onNotification }) => {
    onNotification({ ...start, params: { ...start.params, threadId: "foreign-thread" } });
    onNotification({ ...start, params: { ...start.params, turnId: "foreign-turn" } });
    onNotification(start);
    return { turn: { id: turnId } };
  });
  const sending = session.sendMessage("fixture turn");
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", ...route }));

  const { onNotification } = callbacks;
  const finish = (finished: typeof item) =>
    onNotification({ method: "item/completed", params: { ...route, item: finished } });
  const failed = {
    ...item,
    status: "failed",
    result: {
      content: [{ uri: "file:///private-result" }],
      structuredContent: { token: "private" },
    },
    error: { message: "private-error" },
  };
  const progress = { ...route, itemId: item.id, message: "private-progress" };
  onNotification({ method: "item/mcpToolCall/progress", params: progress });
  onNotification({
    method: "item/completed",
    params: { ...route, turnId: "foreign-turn", item: failed },
  });
  finish({ ...failed, id: "unsafe-label", tool: "private-tool-label\n" });
  finish({ ...item, id: "dynamic-tool", type: "dynamicToolCall", status: "completed" });
  finish(failed);
  finish({ ...item, id: "call-2", status: "future-private-status" });
  finish({ ...item, id: "call-3", status: "completed" });
  onNotification(completed(turnId));
  finish({ ...item, id: "late-item", status: "completed" });
  await sending;
  await session.close();

  const detail = { arguments: '{\n  "token": "[已隐藏]"\n}', result: undefined, error: undefined };
  const failureDetail = {
    ...detail,
    result:
      '{\n  "content": [\n    {\n      "uri": "file:///private-result"\n    }\n  ],\n  "structuredContent": {\n    "token": "[已隐藏]"\n  }\n}',
    error: '{\n  "message": "private-error"\n}',
  };
  const display = {
    type: "mcpToolCall",
    ...route,
    server: item.server,
    tool: item.tool,
    detail,
    resources: [{ uri: "ui://private-app", name: "工具交互界面", app: true }],
  };
  expect(onEvent.mock.calls.map(([event]) => event)).toStrictEqual([
    { type: "thread", threadId },
    { type: "turn", ...route },
    { ...display, itemId: item.id, stage: "started", status: "inProgress" },
    {
      ...display,
      itemId: "unsafe-label",
      tool: "tool",
      stage: "completed",
      status: "failed",
      detail: failureDetail,
    },
    {
      type: "toolDetail",
      ...route,
      itemId: "dynamic-tool",
      toolType: "dynamicToolCall",
      title: item.tool,
      text: detail.arguments,
      status: "completed",
    },
    { ...display, itemId: item.id, stage: "completed", status: "failed", detail: failureDetail },
    { ...display, itemId: "call-2", stage: "completed", status: "unknown" },
    { ...display, itemId: "call-3", stage: "completed", status: "completed" },
    { type: "completed", ...route },
  ]);
  expect(request.mock.calls.map(([method]) => method)).toStrictEqual([
    "thread/start",
    "turn/start",
  ]);
});

test("preserves null output and exit code when a command is declined", async () => {
  const turnId = "turn-1";
  const item = {
    type: "commandExecution",
    id: "declined-item",
    command: "skipped",
    cwd: workspace,
    status: "declined",
    aggregatedOutput: null,
    exitCode: null,
  } as const;
  const { session, onEvent } = await openSession(async ({ onNotification }) => {
    onNotification({ method: "item/completed", params: { threadId, turnId, item } });
    onNotification(completed(turnId));
    return { turn: { id: turnId } };
  });
  await session.sendMessage("try command");
  await session.close();
  expect(onEvent.mock.calls.map(([event]) => event)).toStrictEqual([
    { type: "thread", threadId },
    { type: "turn", threadId, turnId },
    {
      type: "commandCompleted",
      threadId,
      turnId,
      itemId: item.id,
      command: item.command,
      cwd: workspace,
      status: "declined",
      aggregatedOutput: null,
      exitCode: null,
    },
    { type: "completed", threadId, turnId },
  ]);
});

test("routes pinned file snapshots and patch replacements only for the active turn", async () => {
  const ids = { threadId, turnId: "turn-file" };
  const changes = [
    { path: "甲.md", kind: { type: "add" }, diff: "new\n" },
    { path: "乙.md", kind: { type: "delete" }, diff: "old\n" },
    { path: "旧.ts", kind: { type: "update", move_path: "新.ts" }, diff: "@@\n-a\n+b" },
  ];
  const item = { type: "fileChange", id: "patch", status: "inProgress", changes: [] };
  const { session, onEvent } = await openSession(async ({ onNotification }) => {
    onNotification({ method: "item/started", params: { ...ids, item } });
    for (const scope of [
      { ...ids, threadId: "foreign" },
      { ...ids, turnId: "stale" },
    ])
      onNotification({
        method: "item/fileChange/patchUpdated",
        params: { ...scope, itemId: "patch", changes },
      });
    onNotification({
      method: "item/fileChange/patchUpdated",
      params: { ...ids, itemId: "patch", changes: [...changes, { path: 42 }] },
    });
    onNotification({
      method: "item/fileChange/patchUpdated",
      params: { ...ids, itemId: "patch", changes },
    });
    onNotification({
      method: "item/completed",
      params: { ...ids, item: { ...item, status: "failed", changes } },
    });
    onNotification(completed(ids.turnId));
    return { turn: { id: ids.turnId } };
  });
  await session.sendMessage("show patch");
  await session.close();
  const events = onEvent.mock.calls.map(([e]) => e).filter((e) => e.type === "fileChange");
  const normalized = [
    { path: "甲.md", operation: "add", diff: "new\n" },
    { path: "乙.md", operation: "delete", diff: "old\n" },
    { path: "旧.ts", operation: "update", movePath: "新.ts", diff: "@@\n-a\n+b" },
  ];
  const base = { ...ids, itemId: "patch", type: "fileChange" };
  expect(events).toEqual([
    { ...base, stage: "started", status: "inProgress", changes: [] },
    { ...base, stage: "updated", status: "inProgress", changes: normalized },
    { ...base, stage: "completed", status: "failed", changes: normalized },
  ]);
});

const patchRoute = { threadId, turnId: "turn-patch", itemId: "patch" };
const added = { path: "notes.txt", kind: { type: "add" }, diff: "hello\n" };

async function openReviewSession(start: Parameters<typeof openSession>[0]) {
  const fixture = await openSession(start, true);
  const { callbacks, onEvent } = fixture;
  function patch(changes: unknown) {
    callbacks.onNotification({
      method: "item/fileChange/patchUpdated",
      params: { ...patchRoute, changes },
    });
  }
  function ask(id: number | string, extra?: Packet["params"]) {
    const reply = vi.fn<(decision: "accept" | "decline") => void>();
    expect(callbacks.onFileApproval).toBeTypeOf("function");
    callbacks.onFileApproval!(
      { id, method: "item/fileChange/requestApproval", params: { ...patchRoute, ...extra } },
      reply,
    );
    return reply;
  }
  function offer() {
    const events: ConversationEvent[] = onEvent.mock.calls.map(([event]) => event);
    const requested = events.filter((event) => event.type === "fileApprovalRequested").at(-1);
    if (!requested) throw new Error("Missing file approval offer");
    const answer: DecideFileApproval = {
      ...patchRoute,
      workspacePath: workspace,
      requestId: "submission",
      approvalKey: requested.approvalKey,
      decision: "accept",
    };
    return { requested, answer };
  }
  return { ...fixture, patch, ask, offer };
}

async function openReviewTurn() {
  const fixture = await openReviewSession(async () => ({ turn: { id: patchRoute.turnId } }));
  const { session, callbacks, onEvent } = fixture;
  const sending = session.sendMessage("review change");
  await vi.waitFor(() =>
    expect(onEvent).toHaveBeenCalledWith({ type: "turn", threadId, turnId: patchRoute.turnId }),
  );
  async function finish() {
    callbacks.onNotification(completed(patchRoute.turnId));
    await sending;
    await session.close();
  }
  return { ...fixture, finish, sending };
}

test.each(["accept", "decline"] as const)(
  "answers a scoped file approval once with %s without widening policy",
  async (decision) => {
    const { session, request, onEvent, patch, ask, offer, finish } = await openReviewTurn();
    expect(request.mock.calls).toEqual([
      [
        "thread/start",
        {
          cwd: workspace,
          sandbox: "read-only",
          approvalPolicy: "never",
          approvalsReviewer: "user",
          runtimeWorkspaceRoots: [workspace],
        },
      ],
      [
        "turn/start",
        { threadId, input: [{ type: "text", text: "review change", text_elements: [] }] },
      ],
    ]);
    patch([added]);
    const reply = ask("wire-id", { reason: "Add a note" });
    const { requested, answer } = offer();
    expect(requested).toStrictEqual({
      ...patchRoute,
      type: "fileApprovalRequested",
      approvalKey: expect.any(String),
      changes: [{ path: added.path, operation: "add", diff: added.diff }],
      reason: "Add a note",
    });
    expect(requested.approvalKey).not.toBe("wire-id");
    for (const key of ["threadId", "turnId", "itemId", "approvalKey"] as const)
      expect(() => session.decideFileApproval({ ...answer, [key]: "stale" })).toThrow();
    expect(reply).not.toHaveBeenCalled();
    session.decideFileApproval({ ...answer, decision });
    expect(() => session.decideFileApproval(answer)).toThrow();
    expect(reply.mock.calls).toEqual([[decision]]);
    expect(onEvent).toHaveBeenCalledWith({
      ...patchRoute,
      type: "fileApprovalClosed",
      approvalKey: answer.approvalKey,
    });
    await finish();
  },
);

test("a patch revision declines the old offer and requires a fresh decision even for the same wire ID", async () => {
  const { session, patch, ask, offer, finish } = await openReviewTurn();
  patch([added]);
  const first = ask(5);
  const old = offer().answer;
  patch([{ ...added, diff: "revised\n" }]);
  expect(first.mock.calls).toEqual([["decline"]]);
  const next = ask(5);
  const { requested, answer } = offer();
  expect(requested.changes[0]?.diff).toBe("revised\n");
  expect(answer.approvalKey).not.toBe(old.approvalKey);
  expect(() => session.decideFileApproval(old)).toThrow();
  expect(next).not.toHaveBeenCalled();
  session.decideFileApproval(answer);
  expect(next.mock.calls).toEqual([["accept"]]);
  await finish();
});

test("missing, malformed, out-of-project, and broadened approvals are declined without offering a decision", async () => {
  const { patch, ask, onEvent, finish } = await openReviewTurn();
  const declines = [ask(0)];
  for (const changes of [
    [],
    [{ ...added, diff: "" }],
    [added, { path: 7 }],
    [{ ...added, path: "../other/notes.txt" }],
    [{ ...added, kind: { type: "update", move_path: "../other/moved.txt" } }],
  ]) {
    patch([added]); // An invalid replacement must also forget a previous valid snapshot.
    patch(changes);
    declines.push(ask(declines.length));
  }
  patch([added]);
  for (const extra of [
    { grantRoot: workspace },
    { turnId: "foreign" },
    { threadId: "foreign" },
    { itemId: "unknown" },
  ])
    declines.push(ask(declines.length, extra));
  for (const reply of declines) expect(reply.mock.calls).toEqual([["decline"]]);
  expect(onEvent).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "fileApprovalRequested" }),
  );
  await finish();
});

test("disconnect revokes the pending decision and rejects the active turn", async () => {
  const { session, callbacks, patch, ask, offer, sending } = await openReviewTurn();
  patch([added]);
  const reply = ask(9);
  const { answer } = offer();
  const failed = expect(sending).rejects.toThrow("lost connection");
  callbacks.onDisconnect(new Error("lost connection"));
  await failed;
  expect(() => session.decideFileApproval(answer)).toThrow();
  expect(reply).not.toHaveBeenCalledWith("accept");
  await session.close();
});

test("a server-resolved request closes the matching offer without sending another decision", async () => {
  const { session, callbacks, onEvent, patch, ask, offer, finish } = await openReviewTurn();
  patch([added]);
  const reply = ask("13");
  const { answer } = offer();
  const closed = { type: "fileApprovalClosed", ...patchRoute, approvalKey: answer.approvalKey };
  const resolved = (requestId: number | string) =>
    callbacks.onNotification({ method: "serverRequest/resolved", params: { threadId, requestId } });
  resolved(13);
  expect(onEvent).not.toHaveBeenCalledWith(closed);
  resolved("13");
  expect(onEvent).toHaveBeenCalledWith(closed);
  expect(() => session.decideFileApproval(answer)).toThrow();
  await finish();
  expect(reply).not.toHaveBeenCalled();
});

test("turn/start acknowledgement replays early approvals and snapshots in arrival order", async () => {
  const { session, callbacks, patch, ask, offer, onEvent } = await openReviewSession(async () => ({
    turn: { id: patchRoute.turnId },
  }));
  const sending = session.sendMessage("review change");
  const beforeSnapshot = ask(1);
  patch([added]);
  const afterSnapshot = ask(2);
  const eventTypes = () => onEvent.mock.calls.map(([event]) => event.type);
  expect(eventTypes()).toEqual(["thread"]);
  expect(beforeSnapshot).not.toHaveBeenCalled();
  expect(afterSnapshot).not.toHaveBeenCalled();

  await vi.waitFor(() =>
    expect(eventTypes()).toEqual(["thread", "turn", "fileChange", "fileApprovalRequested"]),
  );
  expect(beforeSnapshot.mock.calls).toEqual([["decline"]]);
  expect(afterSnapshot).not.toHaveBeenCalled();
  const { requested, answer } = offer();
  expect(requested.changes).toEqual([{ path: added.path, operation: "add", diff: added.diff }]);
  session.decideFileApproval(answer);
  callbacks.onNotification(completed(patchRoute.turnId));
  await sending;
  await session.close();
  expect(afterSnapshot.mock.calls).toEqual([["accept"]]);
});

test("a rejected turn/start declines its buffered approval once without publishing the snapshot or offer", async () => {
  const { session, patch, ask, onEvent } = await openReviewSession(async () => {
    throw new Error("start rejected");
  });
  const sending = session.sendMessage("review change");
  patch([added]);
  const reply = ask(1);
  expect(reply).not.toHaveBeenCalled();
  await expect(sending).rejects.toThrow("start rejected");
  expect(reply.mock.calls).toEqual([["decline"]]);
  await session.close();
  expect(reply).toHaveBeenCalledTimes(1);
  expect(onEvent.mock.calls).toEqual([[{ type: "thread", threadId }]]);
});

test("projects a scoped retry before the receipt without leaking proxy details or resubmitting", async () => {
  const { session, callbacks, onEvent, request } = await openReviewSession(async () => ({
    turn: { id: patchRoute.turnId },
  }));
  const sending = session.sendMessage("retry");
  const retry = (turnId: string) =>
    callbacks.onNotification({
      method: "error",
      params: {
        threadId,
        turnId,
        willRetry: true,
        error: {
          message: "Reconnecting... 2/5",
          additionalDetails:
            "unexpected status 502 Bad Gateway: unexpected EOF during handshake, url: https://example.invalid/?token=secret",
        },
      },
    });
  retry("stale");
  retry(patchRoute.turnId);
  await vi.waitFor(() =>
    expect(onEvent).toHaveBeenLastCalledWith({
      type: "connection",
      threadId,
      turnId: patchRoute.turnId,
      connection: {
        label: "正在重新连接 2/5",
        detail: "HTTP 502 · 上游连接握手失败，连接提前关闭（unexpected EOF）。",
      },
    }),
  );
  expect(onEvent.mock.calls.map(([e]) => e.type)).toEqual(["thread", "turn", "connection"]);
  callbacks.onNotification(completed(patchRoute.turnId));
  await sending;
  retry(patchRoute.turnId);
  expect(onEvent.mock.lastCall?.[0].type).toBe("completed");
  expect(request.mock.calls.filter(([m]) => m === "turn/start")).toHaveLength(1);
  await session.close();
});

test("a quiet acknowledged turn rechecks at low frequency without reading history or replaying the prompt", async () => {
  const { session, callbacks, onEvent, request } = await openReviewSession(async () => ({
    turn: { id: patchRoute.turnId },
  }));
  vi.useFakeTimers();
  try {
    const sending = session.sendMessage("wait");
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "thread/start",
      "turn/start",
      "thread/read",
      "thread/read",
    ]);
    expect(request.mock.lastCall?.[1]).toEqual({ threadId, includeTurns: false });
    expect(onEvent.mock.lastCall?.[0].connection.label).toBe("正在等待响应");
    callbacks.onNotification(completed(patchRoute.turnId));
    await sending;
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});

test("two timed-out probes retire a silent owner, but late progress cancels verification", async () => {
  for (const recover of [true, false]) {
    const { session, callbacks, request, onEvent } = await openReviewSession(async () => ({
      turn: { id: patchRoute.turnId },
    }));
    vi.useFakeTimers();
    try {
      const result = session.sendMessage("wait").catch((err: Error) => err);
      await vi.advanceTimersByTimeAsync(0);
      request.mockImplementation(
        async (_method, _params, signal) =>
          new Promise<never>((_, reject) =>
            signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
          ),
      );
      await vi.advanceTimersByTimeAsync(35_000);
      expect(onEvent.mock.lastCall?.[0].connection.label).toBe("正在核对连接");
      if (recover)
        callbacks.onNotification({
          method: "item/agentMessage/delta",
          params: { ...patchRoute, delta: "response" },
        });
      await vi.advanceTimersByTimeAsync(16_000);
      expect(request.mock.calls.filter(([m]) => m === "thread/read")).toHaveLength(recover ? 1 : 2);
      if (recover) callbacks.onNotification(completed(patchRoute.turnId));
      if (recover) expect(await result).toBeUndefined();
      else expect(await result).toBeInstanceOf(Error);
      expect(request.mock.calls.filter(([m]) => m === "turn/start")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      await session.close();
    }
  }
});

test("a lost terminal after an error is reconciled once, never resent", async () => {
  const { session, callbacks, request, onEvent } = await openReviewSession(async () => ({
    turn: { id: patchRoute.turnId },
  }));
  vi.useFakeTimers();
  try {
    const result = session.sendMessage("error").catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(0);
    const error = {
      method: "error",
      params: { threadId, turnId: patchRoute.turnId, willRetry: false },
    };
    callbacks.onNotification(error);
    await vi.advanceTimersByTimeAsync(4000);
    callbacks.onNotification(error);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await result).toMatchObject({ observed: "unknown" });
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "thread/start",
      "turn/start",
      "thread/read",
    ]);
    callbacks.onNotification(completed(patchRoute.turnId));
    expect(onEvent.mock.lastCall?.[0].type).toBe("turn");
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});

test("stream progress and retries keep monitoring alive, but approvals pause it", async () => {
  const { session, callbacks, request, patch, ask, offer } = await openReviewSession(async () => ({
    turn: { id: patchRoute.turnId },
  }));
  vi.useFakeTimers();
  try {
    const sending = session.sendMessage("live");
    await vi.advanceTimersByTimeAsync(0);
    callbacks.onNotification({
      method: "item/agentMessage/delta",
      params: { ...patchRoute, delta: "partial" },
    });
    const reads = () => request.mock.calls.filter(([m]) => m === "thread/read").length;
    await vi.advanceTimersByTimeAsync(30000);
    expect(reads()).toBe(1);
    callbacks.onNotification({ method: "error", params: { ...patchRoute, willRetry: true } });
    await vi.advanceTimersByTimeAsync(30000);
    expect(reads()).toBe(2);
    patch([added]);
    ask(4);
    await vi.advanceTimersByTimeAsync(180000);
    expect(reads()).toBe(2);
    session.decideFileApproval(offer().answer);
    await vi.advanceTimersByTimeAsync(30000);
    expect(reads()).toBe(3);
    callbacks.onNotification(completed(patchRoute.turnId));
    await sending;
    await vi.advanceTimersByTimeAsync(180000);
    expect(reads()).toBe(3);
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});

test("a sparse terminal retains the scoped error category without the provider payload", async () => {
  const { session, callbacks, sending, request } = await openReviewTurn();
  callbacks.onNotification({
    method: "error",
    params: {
      ...patchRoute,
      willRetry: false,
      error: { message: "unexpected status 401, url: https://invalid/?token=hidden" },
    },
  });
  callbacks.onNotification({
    method: "turn/completed",
    params: { threadId, turn: { id: patchRoute.turnId, status: "failed" } },
  });
  await expect(sending).rejects.toMatchObject({
    failureKind: "authorization",
    message: "HTTP 401 · 供应商拒绝授权。",
  });
  expect(request.mock.calls.some(([m]) => m === "thread/read")).toBe(false);
  await session.close();
});

test("a non-retrying turn error revokes the pending key before turn/completed", async () => {
  const { session, callbacks, onEvent, patch, ask, offer, sending } = await openReviewTurn();
  const { turnId } = patchRoute;
  patch([added]);
  const reply = ask(3);
  const { answer } = offer();
  callbacks.onNotification({ method: "error", params: { threadId, turnId, willRetry: true } });
  expect(reply).not.toHaveBeenCalled();
  callbacks.onNotification({ method: "error", params: { threadId, turnId, willRetry: false } });
  expect(onEvent).toHaveBeenLastCalledWith({
    type: "fileApprovalClosed",
    ...patchRoute,
    approvalKey: answer.approvalKey,
  });
  expect(() => session.decideFileApproval(answer)).toThrow();
  expect(reply.mock.calls).toEqual([["decline"]]);
  callbacks.onNotification({
    method: "turn/completed",
    params: {
      threadId,
      turn: {
        id: turnId,
        status: "failed",
        error: {
          message: "turn failed",
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
        },
        durationMs: 9,
      },
    },
  });
  await expect(sending).rejects.toMatchObject({
    message: "turn failed",
    failureKind: "rateLimit",
    durationMs: 9,
  });
  expect(onEvent).toHaveBeenLastCalledWith({
    type: "fileApprovalClosed",
    ...patchRoute,
    approvalKey: answer.approvalKey,
  });
  await session.close();
  expect(reply).toHaveBeenCalledTimes(1);
});

test("interrupt targets an acknowledged live turn; only its terminal notification releases the next send", async () => {
  const target = { threadId, turnId: "turn-1" };
  let turns = 0;
  const { session, callbacks, onEvent, request, close } = await openSession(async () => ({
    turn: { id: `turn-${++turns}` },
  }));
  await expect(session.interruptTurn(target)).rejects.toThrow();
  const settled = vi.fn();
  const sending = session.sendMessage("first").then(settled);
  await expect(session.interruptTurn(target)).rejects.toThrow(); // turn/start not acknowledged yet
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", ...target }));
  await expect(session.interruptTurn({ ...target, threadId: "foreign" })).rejects.toThrow();
  await expect(session.interruptTurn({ ...target, turnId: "stale" })).rejects.toThrow();
  const stops = () => request.mock.calls.filter(([method]) => method === "turn/interrupt");
  expect(stops()).toEqual([]);

  await Promise.all([session.interruptTurn(target), session.interruptTurn(target)]);
  await session.interruptTurn(target); // The acknowledgment is not turn completion.
  expect(stops()).toEqual([["turn/interrupt", target, expect.any(AbortSignal)]]);
  const terminal = completed(target.turnId, "interrupted", 0);
  callbacks.onNotification(completed("stale", "interrupted"));
  callbacks.onNotification({ ...terminal, params: { ...terminal.params, threadId: "foreign" } });
  expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(["thread", "turn"]);
  await expect(session.sendMessage("too early")).rejects.toThrow();
  expect(settled).not.toHaveBeenCalled();
  callbacks.onNotification(terminal);
  await sending;
  expect(onEvent).toHaveBeenLastCalledWith({ type: "interrupted", ...target, durationMs: 0 });

  const followup = session.sendMessage("continue");
  await vi.waitFor(() =>
    expect(onEvent).toHaveBeenCalledWith({ type: "turn", threadId, turnId: "turn-2" }),
  );
  await expect(session.interruptTurn(target)).rejects.toThrow();
  callbacks.onNotification(terminal);
  callbacks.onNotification(completed("turn-2", "completed", -1));
  await followup;
  expect(onEvent.mock.lastCall?.[0]).toStrictEqual({
    type: "completed",
    threadId,
    turnId: "turn-2",
  });
  expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
    "thread",
    "turn",
    "interrupted",
    "turn",
    "completed",
  ]);
  expect(openAppServer).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  await session.close();
});

test("interrupt failure permits retry without reviving approvals or overriding natural completion", async () => {
  const { session, onEvent, request, patch, ask, offer, finish } = await openReviewTurn();
  patch([added]);
  const original = ask(1);
  const { answer } = offer();
  const target = { threadId, turnId: patchRoute.turnId };
  request.mockRejectedValueOnce(new Error("interrupt refused"));
  const stopping = session.interruptTurn(target);
  expect(original.mock.calls).toEqual([["decline"]]);
  expect(() => session.decideFileApproval(answer)).toThrow();
  await expect(stopping).rejects.toThrow("interrupt refused");
  await expect(session.sendMessage("still active")).rejects.toThrow();
  await session.interruptTurn(target);
  patch([added]);
  expect(ask(2).mock.calls).toEqual([["decline"]]);
  expect(request.mock.calls.filter(([method]) => method === "turn/interrupt")).toEqual([
    ["turn/interrupt", target, expect.any(AbortSignal)],
    ["turn/interrupt", target, expect.any(AbortSignal)],
  ]);
  await finish();
  expect(onEvent).toHaveBeenLastCalledWith({ type: "completed", ...target });
  expect(onEvent).not.toHaveBeenCalledWith({ type: "interrupted", ...target });
});

const resumeCwd = resolve(".");
const resumeThread = { id: threadId, cwd: resumeCwd, turns: [] };
const resumeResult = {
  ...readOnlyReceipt(threadId, resumeCwd),
  thread: resumeThread,
  cwd: resumeCwd,
  sandbox: { type: "readOnly", networkAccess: false },
  approvalPolicy: "never",
};

function mockResume(result: NonNullable<Packet["result"]>) {
  const close = vi.fn(async () => {});
  const request = vi.fn(async (_method: string, _params: object) => result);
  vi.mocked(openAppServer).mockReset().mockResolvedValue({ close, request });
  const onEvent = vi.fn();
  const open = (id = threadId) =>
    openConversation({
      workspace: resumeCwd,
      resumeThreadId: id,
      onEvent,
      enableFileApprovals: true,
    });
  return { close, request, onEvent, open };
}

test("resume hydrates the recorded thread under read-only/never and emits no historical live events", async () => {
  const turn = {
    id: "old",
    status: "interrupted",
    itemsView: "full",
    items: [
      { type: "agentMessage", id: "answer", text: "stored answer" },
      { type: "fileApprovalRequested", id: "offer", approvalKey: "stale" },
    ],
  };
  const { open, onEvent, request } = mockResume({
    ...resumeResult,
    thread: { ...resumeThread, turns: [turn] },
  });
  const session = await open();
  expect(request.mock.calls).toEqual([
    [
      "thread/resume",
      {
        threadId,
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        runtimeWorkspaceRoots: [resumeCwd],
        excludeTurns: false,
      },
    ],
  ]);
  expect(session.threadId).toBe(threadId);
  expect(session.history).toEqual([
    {
      threadId,
      turnId: "old",
      prompt: "",
      status: "interrupted",
      events: [
        { type: "message", threadId, turnId: "old", itemId: "answer", text: "stored answer" },
      ],
    },
  ]);
  expect(onEvent.mock.calls).toEqual([[{ type: "thread", threadId }]]);
  await expect(session.interruptTurn({ threadId, turnId: "old" })).rejects.toThrow();
  await session.close();
});

test.each([
  ["wrong ID", { thread: { ...resumeThread, id: "another" } }],
  ["different stored workspace", { thread: { ...resumeThread, cwd: resolve("..") } }],
  ["different effective workspace", { cwd: resolve("..") }],
  ["relative stored workspace", { thread: { ...resumeThread, cwd: "." } }],
  ["missing workspace", { thread: { id: threadId, turns: [] } }],
  ["missing history", { thread: { id: threadId, cwd: resumeCwd } }],
  [
    "unloaded items",
    { thread: { ...resumeThread, turns: [{ id: "t", itemsView: "summary", items: [] }] } },
  ],
  ["writable sandbox", { sandbox: { type: "workspaceWrite" } }],
  ["missing experiment", { activePermissionProfile: undefined }],
  ["named profile", { activePermissionProfile: { id: "custom" } }],
  ["network allowed", { sandbox: { type: "readOnly", networkAccess: true } }],
  ["other workspace root", { runtimeWorkspaceRoots: [resumeCwd, resolve("..")] }],
  ["automatic reviewer", { approvalsReviewer: "auto_review" }],
  ["approvals enabled", { approvalPolicy: "on-request" }],
] as const)(
  "resume rejects %s and closes without events or fallback",
  async (_reason, override) => {
    const { open, close, request, onEvent } = mockResume({ ...resumeResult, ...override });
    await expect(open()).rejects.toThrow();
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/resume"]);
    expect(close).toHaveBeenCalledOnce();
    expect(onEvent).not.toHaveBeenCalled();
  },
);

test("an empty saved ID cannot fall through to thread/start", async () => {
  const { open, request } = mockResume(resumeResult);
  await expect(open("")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

test("resume compares workspace identity through directory aliases", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codex-resume-"));
  const alias = join(dir, "workspace");
  try {
    await symlink(resumeCwd, alias, process.platform === "win32" ? "junction" : "dir");
    try {
      const { open } = mockResume({ ...resumeResult, thread: { ...resumeThread, cwd: alias } });
      const session = await open();
      expect(session.history).toEqual([]);
      await session.close();
    } finally {
      await unlink(alias);
    }
  } finally {
    await rmdir(dir);
  }
});

test("a missing saved thread is a restore error, not a new conversation", async () => {
  const { open, request, close, onEvent } = mockResume(resumeResult);
  request.mockRejectedValueOnce(new Error("saved thread not found"));
  await expect(open()).rejects.toThrow("saved thread not found");
  expect(close).toHaveBeenCalledOnce();
  expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/resume"]);
  expect(onEvent).not.toHaveBeenCalled();
});

test("only an explicit follow-up starts a fresh turn on the restored ID", async () => {
  const { open, onEvent, request } = mockResume({
    ...resumeResult,
    thread: { ...resumeThread, turns: [{ id: "past", status: "interrupted", items: [] }] },
  });
  const session = await open();
  const [callbacks] = vi.mocked(openAppServer).mock.calls[0]!;
  request.mockResolvedValueOnce({ turn: { id: "fresh" } });
  const send = session.sendMessage("new prompt");
  const reply = vi.fn();
  callbacks.onFileApproval?.(
    {
      id: 1,
      method: "item/fileChange/requestApproval",
      params: { threadId, turnId: "past", itemId: "edit" },
    },
    reply,
  );
  callbacks.onNotification(completed("past", "interrupted"));
  callbacks.onNotification(completed("fresh"));
  await send;
  expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/resume", "turn/start"]);
  expect(request).toHaveBeenLastCalledWith("turn/start", {
    threadId,
    input: [{ type: "text", text: "new prompt", text_elements: [] }],
  });
  expect(reply.mock.calls).toEqual([["decline"]]);
  expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
    { type: "thread", threadId },
    { type: "turn", threadId, turnId: "fresh" },
    { type: "completed", threadId, turnId: "fresh" },
  ]);
  await session.close();
});

test("turn/start keeps images in ordered image inputs, never in text or emitted events", async () => {
  const { session, request, onEvent } = await openSession(async ({ onNotification }) => {
    onNotification(completed("turn"));
    return { turn: { id: "turn" } };
  });
  const images = ["data:image/png;base64,iVBORw0KGgo=", "data:image/jpeg;base64,/9j/"];
  const imageInputs = images.map((url) => ({ type: "image", url }));
  await expect(session.sendMessage("hello", ["local.png"])).rejects.toThrow();
  await session.sendMessage("  ", images);
  await session.sendMessage(" compare ", images);
  expect(request.mock.calls.slice(1)).toStrictEqual([
    ["turn/start", { threadId, input: imageInputs }],
    [
      "turn/start",
      { threadId, input: [{ type: "text", text: " compare ", text_elements: [] }, ...imageInputs] },
    ],
  ]);
  expect(JSON.stringify(onEvent.mock.calls)).not.toContain("base64");
  await session.close();
});

// Minimal ASCII PDF so both a real multi-page extract and a page without text
// use the production reader. The last page must not appear in the appendix.
function contextPdf(first: string, last: string) {
  const page = (contents: number) =>
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contents} 0 R >>`;
  const stream = (text: string) => {
    const content = text ? `BT /F1 12 Tf 72 720 Td (${text}) Tj ET` : "";
    return `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  };
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    page(5),
    stream(first),
    page(7),
    stream(last),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return Buffer.from(
    pdf +
      `xref\n0 8\n0000000000 65535 f \n${offsets.join("")}trailer << /Size 8 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
  );
}

test("projects only prepared context for a multi-page PDF, unreadable page, reference and body", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codexbun-context-projection-"));
  try {
    const staged = await stageComposerAttachments(
      directory,
      workspace,
      threadId,
      [
        { name: "long.pdf", data: contextPdf("FIRST_PAGE_TEXT", "NOT_INCLUDED") },
        { name: "scan.pdf", data: contextPdf("", "ALSO_NOT_INCLUDED") },
        { name: "binary.bin", data: Buffer.from([0, 1, 2]) },
        { name: "full.txt", data: Buffer.from("INLINE_BODY_TEXT") },
      ].map(({ name, data }) => ({
        name,
        base64: data.toString("base64"),
        mimeType: "application/octet-stream",
      })),
    );
    const message = staged!.append("原始提示", []);
    expect(message.text).toContain("FIRST_PAGE_TEXT");
    expect(message.text).not.toContain("NOT_INCLUDED");
    expect(message.text).toContain("没有可提取的文字");
    expect(message.text).toContain("INLINE_BODY_TEXT");
    const expected = [
      {
        name: "long.pdf",
        index: 0,
        preparation: { kind: "excerpt", range: { kind: "pdf", page: 1 } },
      },
      { name: "scan.pdf", index: 1, preparation: { kind: "unavailable" } },
      { name: "binary.bin", index: 2, preparation: { kind: "reference" } },
      { name: "full.txt", index: 3, preparation: { kind: "body" } },
    ];
    expect(staged!.preparedFiles).toEqual(expected);
    const content = [{ type: "text", text: message.text, text_elements: message.textElements }];
    // A historical turn without this annotation must still render its normal text.
    const history = readHistory(threadId, [
      {
        id: "legacy",
        status: "completed",
        items: [
          { type: "userMessage", id: "legacy-input", content: [{ type: "text", text: "旧历史" }] },
        ],
      },
      {
        id: "with-context",
        status: "completed",
        items: [{ type: "userMessage", id: "input", content }],
      },
    ]);
    expect(history.map(({ prompt, fileAttachments }) => ({ prompt, fileAttachments }))).toEqual([
      { prompt: "旧历史", fileAttachments: undefined },
      { prompt: "原始提示", fileAttachments: expected },
    ]);
    expect(JSON.stringify(history)).not.toMatch(/FIRST_PAGE_TEXT|INLINE_BODY_TEXT|files-[a-z0-9]+/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  { page: "", excerpt: "此 PDF 的", preparation: { kind: "unavailable" } },
  {
    page: "TWELVE_BYTES_AND_MORE",
    excerpt: "TWELVE_BYTES",
    preparation: { kind: "excerpt", range: { kind: "pdf", page: 1 } },
  },
])(
  "keeps PDF preparation through a 12-byte appendix budget ($excerpt)",
  async ({ page, excerpt, preparation }) => {
    const directory = await mkdtemp(join(tmpdir(), "codexbun-context-budget-"));
    try {
      const staged = await stageComposerAttachments(
        directory,
        workspace,
        threadId,
        [Buffer.alloc(8192, "a"), Buffer.alloc(8180, "b"), contextPdf(page, "NOT_INCLUDED")].map(
          (data, index) => ({
            name: index === 2 ? "last.pdf" : `${index}.txt`,
            base64: data.toString("base64"),
            mimeType: "application/octet-stream",
          }),
        ),
      );
      const message = staged!.append("原始提示", []);
      expect(JSON.parse(message.text.split("\n").at(-1)!)).toEqual({
        name: "last.pdf",
        path: expect.any(String),
        documentExcerpt: excerpt,
        documentExcerptRange: { kind: "pdf", page: 1 },
        documentNote:
          "This excerpt is incomplete; the staged attachment contains additional content.",
      });
      const content = [{ type: "text", text: message.text, text_elements: message.textElements }];
      const [restored] = readHistory(threadId, [
        {
          id: "limited-context",
          status: "completed",
          items: [{ type: "userMessage", id: "input", content }],
        },
      ]);
      expect(restored.prompt).toBe("原始提示");
      const expected = { name: "last.pdf", index: 2, preparation };
      expect([staged!.preparedFiles[2], restored.fileAttachments?.[2]]).toEqual([
        expected,
        expected,
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test("opens live main and steer PDFs at the same turn-wide indices as restored history", async () => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "codexbun-live-documents-")));
  const workspacePath = join(directory, "project");
  await mkdir(workspacePath);
  const attachmentDirectory = join(directory, "attachments");
  const threadId = "0198eb48-8953-7f24-9acc-000000000031";
  const turnId = "live-documents";
  const requestId = "main-documents";
  const route = { workspacePath, requestId };
  const target = { ...route, threadId, turnId };
  const historyConnections = createHistoryConnections();
  const onEvent = vi.fn<(event: ConversationEvent) => void>();
  const owner = createWindowWorkspace(
    async () => [workspacePath],
    { onEvent, historyConnections, attachmentDirectory },
    undefined,
    createThreadStore(join(directory, "registry")),
  );
  const items: { type: "userMessage"; id: string; content: unknown }[] = [];
  let callbacks: ServerCallbacks | undefined;
  let mismatched = false;
  const thread = {
    id: threadId,
    source: "cli",
    cwd: workspacePath,
    ephemeral: false,
    updatedAt: 1234,
    status: { type: "active", activeFlags: [] },
    archived: false,
    turns: [],
  };
  const request = vi.fn(async (method: string, params?: unknown): Promise<Packet["result"]> => {
    if (method === "thread/start") return readOnlyReceipt(threadId, workspacePath);
    const turns = [{ id: turnId, status: "inProgress", items, itemsView: "full" }];
    if (method === "thread/list") return { data: items.length ? [thread] : [], nextCursor: null };
    if (method === "thread/read")
      return {
        thread: {
          ...thread,
          turns: (params as { includeTurns: boolean }).includeTurns ? turns : [],
        },
      };
    if (method === "thread/turns/list") return { data: turns, nextCursor: null };
    if (method === "turn/start" || method === "turn/steer") {
      items.push({
        type: "userMessage",
        id: `input-${items.length}`,
        content: (params as { input: unknown }).input,
      });
      return method === "turn/start"
        ? { turn: { id: turnId } }
        : { turnId: mismatched ? "unexpected-turn" : turnId };
    }
    throw new Error(`Unexpected engine request ${method}`);
  });
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    if (options.conversation) callbacks = options;
    return { request, async close() {} };
  });
  const pdf = (name: string, text: string) => ({
    name,
    mimeType: "application/pdf",
    base64: contextPdf(text, "SECOND_PAGE").toString("base64"),
  });
  const documents = [
    pdf("first.pdf", "FIRST_DOCUMENT"),
    pdf("second.pdf", "SECOND_DOCUMENT"),
    pdf("second.pdf", "THIRD_DOCUMENT"),
  ];
  const openDocument = (index: number) =>
    owner.getHistoricalDocument({
      workspacePath,
      threadId,
      turnId,
      index,
      documentRange: { kind: "pdf", page: 1 },
    });
  const steer = (text: string, ...attachments: ComposerFileAttachment[]) =>
    owner.steerTurn({ ...target, text, attachments });
  try {
    await owner.selectWorkspace();
    expect(await owner.getConversationHistory({ workspacePath })).toEqual([]);
    owner.submitMessage({
      ...route,
      text: "main",
      attachments: [
        documents[0]!,
        { name: "blob.bin", mimeType: "application/octet-stream", base64: "AAEC" },
      ],
    });
    const ack = () =>
      onEvent.mock.calls.map(([event]) => event).find((event) => event.type === "turn");
    await vi.waitFor(() => expect(ack()?.fileAttachments).toBeDefined());
    const first = ack()?.fileAttachments?.[0];
    const { fileAttachments: firstSteer } = await steer("steer one", documents[1]!, {
      name: "notes.md",
      mimeType: "text/markdown",
      base64: "bm90ZXM=",
    });
    const { fileAttachments: secondSteer } = await steer("steer two", documents[2]!);
    const liveDocs = [first, firstSteer?.[0], secondSteer?.[0]];
    expect(request.mock.calls.filter(([method]) => method === "thread/turns/list")).toHaveLength(0);
    // Same host lookup that a click on a live message uses, without restoring the transcript.
    for (const [i, text] of ["FIRST_DOCUMENT", "SECOND_DOCUMENT", "THIRD_DOCUMENT"].entries()) {
      await expect(openDocument(liveDocs[i]!.index)).resolves.toMatchObject({ text });
    }
    expect(liveDocs.map((file) => file?.index)).toEqual([0, 2, 4]);
    expect(firstSteer?.[1]).toMatchObject({ index: 3, preparation: { kind: "body" } });
    const restored = readHistory(threadId, [{ id: turnId, status: "inProgress", items }])[0];
    expect(restored.fileAttachments?.map(({ index, name }) => [index, name])).toEqual([
      [0, "first.pdf"],
      [1, "blob.bin"],
      [2, "second.pdf"],
      [3, "notes.md"],
      [4, "second.pdf"],
    ]);
    await expect(
      owner.getHistoricalDocument({
        workspacePath,
        threadId: "foreign",
        turnId,
        index: 2,
        documentRange: { kind: "pdf", page: 1 },
      }),
    ).rejects.toThrow("附件不属于当前会话");

    // An ambiguous receipt may hide an accepted batch. Later labels may describe their own
    // preparation but must not turn a batch-local index into a link to somebody else's file.
    mismatched = true;
    await expect(
      steer("possibly accepted", pdf("unknown.pdf", "UNKNOWN_DOCUMENT")),
    ).rejects.toThrow("未能确认引导消息已送达");
    mismatched = false;
    const confirmed = await steer("confirmed later", pdf("later.pdf", "LATER_DOCUMENT"));
    expect(confirmed.fileAttachments).toEqual([
      {
        name: "later.pdf",
        index: 0,
        historyIndexUnconfirmed: true,
        preparation: { kind: "excerpt", range: { kind: "pdf", page: 1 } },
      },
    ]);
    const last = readHistory(threadId, [
      { id: turnId, status: "inProgress", items },
    ])[0].fileAttachments?.at(-1);
    expect(last).toMatchObject({ name: "later.pdf", index: 6 });
    await expect(openDocument(last!.index)).resolves.toMatchObject({ text: "LATER_DOCUMENT" });
    callbacks!.onNotification(completed(turnId));
  } finally {
    vi.mocked(openAppServer).mockReset();
    await owner.close();
    await historyConnections.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("sends a bounded document excerpt and steers with inline text without exposing either in restored prompts", async () => {
  const attachmentDirectory = await mkdtemp(join(tmpdir(), "codexbun-attachment-wire-"));
  const turnId = "turn-files";
  let callbacks!: ServerCallbacks;
  const request = vi.fn(async (method: string, _params: unknown) => {
    if (method === "thread/start") return readOnlyReceipt(threadId, workspace);
    if (method === "turn/start") return { turn: { id: turnId } };
    if (method === "turn/steer") return { turnId };
    throw new Error("unexpected request");
  });
  vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
    callbacks = options;
    return { request, close: vi.fn(async () => {}) };
  });
  const onEvent = vi.fn();
  const session = await openConversation({ workspace, onEvent, attachmentDirectory });
  try {
    const bytes = await readFile(new URL("../../../fixtures/office/slides.pptx", import.meta.url));
    const send = session.sendMessage("", undefined, undefined, undefined, undefined, [
      {
        name: "报告.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        base64: bytes.toString("base64"),
      },
    ]);
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith({
        type: "turn",
        threadId,
        turnId,
        fileAttachments: [
          {
            name: "报告.pptx",
            index: 0,
            preparation: { kind: "excerpt", range: { kind: "pptx", page: 1 } },
          },
        ],
      }),
    );
    const { input: first } = request.mock.calls[1]![1] as { input: { text: string }[] };
    const file = JSON.parse(first[0]!.text.split("\n").at(-1)!);
    expect(file.name).toBe("报告.pptx");
    expect(file.path).toMatch(/[/\\]1\.pptx$/u);
    expect(await readFile(file.path)).toEqual(bytes);
    expect(file.documentExcerpt).toBe("第一页");
    expect(file.documentNote).toContain("incomplete");
    expect(first[0]!.text).not.toContain("第二页");
    expect(file.documentExcerptRange).toEqual({ kind: "pptx", page: 1 });

    const image = "data:image/png;base64,iVBORw0KGgo=";
    const markdown = "第一行\n第二行";
    const steerReceipt = await session.steerTurn({
      threadId,
      turnId,
      text: "继续",
      images: [image],
      attachments: [
        {
          name: "notes.md",
          mimeType: "text/markdown",
          base64: Buffer.from(markdown).toString("base64"),
        },
      ],
    });
    const { input: second } = request.mock.calls[2]![1] as { input: { text: string }[] };
    expect(JSON.parse(second[0]!.text.split("\n").at(-1)!)).toEqual({
      name: "notes.md",
      text: markdown,
    });
    expect(second[1]).toEqual({ type: "image", url: image });
    callbacks.onNotification(completed(turnId));
    await send;
    expect(steerReceipt).toEqual({
      turnId,
      fileAttachments: [{ name: "notes.md", index: 1, preparation: { kind: "body" } }],
    });

    const items = [
      { type: "userMessage", id: "first", content: first },
      { type: "userMessage", id: "second", content: second },
    ];
    const history = readHistory(threadId, [{ id: turnId, status: "completed", items }]);
    expect(history[0]).toMatchObject({
      prompt: "\n继续",
      promptBreaks: [1],
      fileAttachments: [
        {
          name: "报告.pptx",
          index: 0,
          preparation: { kind: "excerpt", range: { kind: "pptx", page: 1 } },
        },
        { name: "notes.md", index: 1, messageIndex: 1, preparation: { kind: "body" } },
      ],
      imageAttachments: [{ name: "附件 1", index: 0, messageIndex: 1, url: image }],
    });
    expect(history[0]!.editablePrompt).toBeUndefined();
    expect(JSON.stringify(history)).not.toContain(file.path);
    const [savedBinary, savedMarkdown] = history[0]!.fileAttachments!;
    expect(composerAttachmentHistoryText.get(savedBinary!)).toBeUndefined();
    expect(composerAttachmentHistoryPath.get(savedBinary!)).toBe(file.path);
    expect(JSON.stringify(history)).not.toContain(file.documentExcerpt);
    const range = { kind: "pptx", page: 1 } as const;
    await expect(
      readStagedDocumentPreview(
        attachmentDirectory,
        workspace,
        threadId,
        file.path,
        file.name,
        range,
      ),
    ).resolves.toMatchObject({ text: file.documentExcerpt, documentPage: { page: 1 } });
    await expect(
      readStagedDocumentPreview(
        attachmentDirectory,
        workspace,
        "foreign-thread",
        file.path,
        file.name,
        range,
      ),
    ).rejects.toThrow("附件不属于当前会话");
    expect(composerAttachmentHistoryText.get(savedMarkdown!)).toBe(markdown);
    expect(JSON.stringify(history)).not.toContain("第一行");
    const edit = vi.fn(async () => ({
      data: [{ id: turnId, status: "completed", itemsView: "full", items: [items[0]] }],
      nextCursor: null,
    }));
    await expect(
      revertForEdit(
        edit,
        workspace,
        threadId,
        {
          turnId,
          expectedLastTurnId: turnId,
          originalText: first[0]!.text,
        },
        vi.fn(),
      ),
    ).rejects.toThrow();
    expect(edit).toHaveBeenCalledTimes(1);
  } finally {
    await session.close();
    await rm(attachmentDirectory, { recursive: true, force: true });
  }
});

test.each(["start", "completion", "disconnect"])(
  "image %s failures never expose echoed payloads",
  async (stage) => {
    const image = "data:image/png;base64,iVBORw0KGgo=";
    const { session } = await openSession(async ({ onNotification, onDisconnect }) => {
      if (stage === "start") throw new Error(image);
      if (stage === "disconnect") onDisconnect(new Error(image));
      else
        onNotification({
          method: "turn/completed",
          params: { threadId, turn: { id: "t", status: "failed", error: { message: image } } },
        });
      return { turn: { id: "t" } };
    });
    await expect(session.sendMessage("", [image])).rejects.toThrow(/^Codex image turn failed$/);
    await session.close();
  },
);

test.each(["completed", "inProgress", "absent"] as const)(
  "a missing stop terminal is checked once on the same connection (%s)",
  async (status) => {
    const { session, callbacks, onEvent, request } = await openSession(async () => ({
      turn: { id: "turn-stop" },
    }));
    const result = session.sendMessage("stop fixture").catch((err: unknown) => err);
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith({ type: "turn", threadId, turnId: "turn-stop" }),
    );
    vi.useFakeTimers();
    try {
      request.mockImplementation(async (method) => {
        if (method === "turn/interrupt") return {};
        if (method === "thread/read")
          return {
            thread: {
              id: threadId,
              cwd: workspace,
              ephemeral: false,
              archived: false,
              status: { type: status === "inProgress" ? "active" : "idle" },
              turns:
                status === "absent"
                  ? []
                  : [{ id: "turn-stop", status, durationMs: status === "completed" ? 3 : null }],
            },
          };
        throw new Error("unexpected request: " + method);
      });
      await session.interruptTurn({ threadId, turnId: "turn-stop" });
      expect(request.mock.calls.some(([method]) => method === "thread/read")).toBe(false);
      await vi.advanceTimersByTimeAsync(15000);
      vi.useRealTimers();
      if (status !== "inProgress")
        expect(await result).toMatchObject({
          observed: status === "absent" ? "unknown" : "completed",
        });
      else {
        await vi.waitFor(() =>
          expect(onEvent).toHaveBeenCalledWith({
            type: "stopUnconfirmed",
            threadId,
            turnId: "turn-stop",
            running: status === "inProgress",
          }),
        );
        callbacks.onNotification(completed("turn-stop", "interrupted"));
        expect(await result).toBeUndefined();
      }
      expect(request.mock.calls.map(([method]) => method)).toEqual([
        "thread/start",
        "turn/start",
        "turn/interrupt",
        "thread/read",
      ]);
    } finally {
      vi.useRealTimers();
      await session.close();
    }
  },
);

test("an unresponsive stop probe and stop receipt expire independently without replay", async () => {
  const target = { threadId, turnId: "silent-stop" };
  const { session, close, request, onEvent } = await openSession(async () => ({
    turn: { id: target.turnId },
  }));
  const finished = expect(session.sendMessage("stop fixture")).rejects.toMatchObject({
    observed: "unknown",
  });
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", ...target }));
  vi.useFakeTimers();
  try {
    request.mockImplementation(
      async (_method, _params, signal) =>
        new Promise<never>((_, reject) => {
          signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
        }),
    );
    const stopped = expect(session.interruptTurn(target)).rejects.toThrow(
      "未能确认停止请求是否送达",
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(request.mock.calls.some(([method]) => method === "thread/read")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const interrupt = request.mock.calls.find(([method]) => method === "turn/interrupt")?.[2];
    const read = request.mock.calls.find(([method]) => method === "thread/read")?.[2];
    expect(read?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    await finished;
    expect(read?.aborted).toBe(true);
    expect(interrupt?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await stopped;
    expect(interrupt?.aborted).toBe(true);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "thread/start",
      "turn/start",
      "turn/interrupt",
      "thread/read",
    ]);
    expect(close).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});

test("Computer recipient stays local to one verified connection, account and model", async () => {
  let callbacks!: ServerCallbacks;
  let turnCount = 0;
  const onEvent = vi.fn();
  let account: "chatgpt" | "apiKey" | undefined = "chatgpt";
  let selected = true;
  let accountReads = 0;
  let stalledAccountRead: ReturnType<typeof Promise.withResolvers<AbortSignal>> | undefined;
  const selections: unknown[] = [];
  const computer = vi.fn(
    async (_request: DesktopToolRequest) => new ComputerObservation("windows"),
  );
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async (options) => {
      callbacks = options;
      return {
        computerProvider: (id) =>
          id === "fixture" ? { endpoint: "https://api.openai.com/v1", native: true } : undefined,
        close: async () => {},
        request: async (method, params, signal) => {
          if (method === "thread/start")
            return {
              ...readOnlyReceipt(threadId, workspace),
              model: "fixture-a",
              modelProvider: "fixture",
            };
          if (method === "account/read") {
            accountReads++;
            if (stalledAccountRead) {
              stalledAccountRead.resolve(signal!);
              return new Promise<never>((_, reject) => {
                signal!.addEventListener("abort", () => reject(signal!.reason), { once: true });
              });
            }
            return { account: account && { type: account } };
          }
          if (method === "turn/start") {
            selections.push(
              params && "additionalContext" in params ? params.additionalContext : undefined,
            );
            return { turn: { id: `recipient-${++turnCount}` } };
          }
          throw new Error(`Unexpected request: ${method}`);
        },
      };
    });
  const session = await openConversation({
    binary: resolve("codex.exe"),
    workspace,
    onEvent,
    computerSelected: () => selected,
    computerTool: { specs: [computerSpec], call: computer },
    mode: "read-only",
  });
  async function computerTurn(model: string) {
    const turnId = `recipient-${turnCount + 1}`;
    const sending = session.sendMessage("@Computer check available windows", [], { model });
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn", turnId })),
    );
    const outcome = await callbacks.onDesktopToolCall!(
      {
        tool: computerSpec.name,
        callId: turnId,
        arguments: { action: "list_windows" },
        turnId,
        threadId,
      },
      new AbortController().signal,
    );
    if (!selected) expect(outcome).toBe(unavailableDesktopTool);
    callbacks.onNotification(completed(turnId));
    await sending;
    return computer.mock.lastCall![0];
  }
  try {
    const first = await computerTurn("fixture-a");
    selected = false;
    await computerTurn("fixture-a");
    expect(computer).toHaveBeenCalledOnce();
    expect(accountReads).toBe(1);
    expect(first.computerRecipientSignal?.aborted).toBe(false);
    selected = true;
    const second = await computerTurn("fixture-a");
    expect(accountReads).toBe(2);
    expect(selections).toEqual([
      {
        "codexbun-computer": {
          kind: "application",
          value: expect.stringContaining("explicitly selected"),
        },
      },
      {
        "codexbun-computer": {
          kind: "application",
          value: expect.stringContaining("not selected"),
        },
      },
      {
        "codexbun-computer": {
          kind: "application",
          value: expect.stringContaining("explicitly selected"),
        },
      },
    ]);
    expect(first.computerRecipient).toEqual({
      id: expect.any(String),
      sessionId: expect.any(String),
      label: "OpenAI · fixture-a",
    });
    expect(second.computerRecipient).toEqual(first.computerRecipient);
    expect(second.computerRecipientSignal).toBe(first.computerRecipientSignal);
    const switched = await computerTurn("fixture-b");
    expect(switched.computerRecipient?.sessionId).not.toBe(first.computerRecipient?.sessionId);
    expect(first.computerRecipientSignal?.aborted).toBe(true);
    const switchedBack = await computerTurn("fixture-a");
    expect(switchedBack.computerRecipient?.sessionId).not.toBe(first.computerRecipient?.sessionId);
    callbacks.onNotification({ method: "account/updated", params: {} });
    expect(switchedBack.computerRecipientSignal?.aborted).toBe(true);
    const updated = await computerTurn("fixture-a");
    expect(updated.computerRecipient?.sessionId).not.toBe(
      switchedBack.computerRecipient?.sessionId,
    );
    callbacks.onNotification({ method: "model/rerouted", params: { threadId } });
    expect(updated.computerRecipientSignal?.aborted).toBe(true);
    const rerouted = await computerTurn("fixture-a");
    expect(rerouted.computerRecipient?.sessionId).not.toBe(updated.computerRecipient?.sessionId);
    account = "apiKey";
    const changedAccountMode = await computerTurn("fixture-a");
    expect(rerouted.computerRecipientSignal?.aborted).toBe(true);
    expect(changedAccountMode.computerRecipient?.sessionId).not.toBe(
      rerouted.computerRecipient?.sessionId,
    );
    account = undefined;
    const unknown = await computerTurn("fixture-a");
    expect(unknown.computerRecipient).toBeUndefined();
    expect(changedAccountMode.computerRecipientSignal?.aborted).toBe(true);
    account = "apiKey";
    const verified = await computerTurn("fixture-a");
    expect(verified.computerRecipient?.sessionId).not.toBe(
      changedAccountMode.computerRecipient?.sessionId,
    );
    stalledAccountRead = Promise.withResolvers<AbortSignal>();
    const invalidated = computerTurn("fixture-a");
    const waitingSignal = await stalledAccountRead.promise;
    expect(waitingSignal.aborted).toBe(false);
    callbacks.onNotification({ method: "account/updated", params: {} });
    expect(waitingSignal.aborted).toBe(true);
    expect((await invalidated).computerRecipient).toBeUndefined();
    await session.close();
    expect(verified.computerRecipientSignal?.aborted).toBe(true);
  } finally {
    await session.close();
  }
});

test("Computer and desktop management share a single engine turn without stealing each other's calls", async () => {
  const turnId = "mixed-turn";
  const manage = vi.fn(async () => ({ projects: [] }));
  const computer = vi.fn(async () => new ComputerObservation("available windows"));
  const { session, request, callbacks, onEvent } = await openSession(
    async () => ({ turn: { id: turnId } }),
    false,
    undefined,
    { specs: [desktopSpec], call: manage },
    undefined,
    { specs: [computerSpec, browserSpec], call: computer },
    { mode: "read-only", selected: true },
  );
  try {
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      dynamicTools: [desktopSpec, computerSpec, browserSpec].map(({ name }) => ({
        name,
      })),
    });
    const sending = session.sendMessage("@Computer inspect this project");
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn", turnId })),
    );
    const invoke = (tool: string) =>
      callbacks.onDesktopToolCall!(
        {
          tool,
          callId: tool,
          arguments: tool === computerSpec.name ? { action: "list_windows" } : {},
          turnId,
          threadId,
        },
        new AbortController().signal,
      );
    expect((await invoke(computerSpec.name)).contentItems[0].text).toBe("available windows");
    expect((await invoke(desktopSpec.name)).contentItems[0].text).toBe('{"projects":[]}');
    callbacks.onNotification(completed(turnId));
    await sending;
    expect(await invoke(computerSpec.name)).toBe(unavailableDesktopTool);
    expect(manage).toHaveBeenCalledOnce();
    expect(computer).toHaveBeenCalledOnce();
    expect(request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test.each([
  { selected: true, browser: true },
  { selected: false, browser: true },
  { selected: true, browser: false },
])(
  "normal resume uses retained dynamic tools only when Computer is selected: %j",
  async ({ selected, browser }) => {
    const turnId = "resume-1";
    const call = vi.fn(async () => new ComputerObservation("windows"));
    const selectedComputerContext = vi.fn((tools: ReadonlySet<string>) =>
      browserAvailabilityContext(tools, true),
    );
    const { session, callbacks, onEvent, request } = await openSession(
      async () => ({ turn: { id: turnId } }),
      false,
      undefined,
      undefined,
      threadId,
      { specs: [computerSpec, ...(browser ? [browserSpec] : [])], call },
      { mode: "read-only", selected, selectedComputerContext },
    );
    try {
      const resume = request.mock.calls.find(([method]) => method === "thread/resume")![1];
      expect(resume).toMatchObject({ threadId, excludeTurns: false });
      expect(resume).not.toHaveProperty("dynamicTools");
      expect(JSON.stringify(resume)).not.toContain("mcp_servers.codexbun_computer_");
      const sending = session.sendMessage("fixture");
      await vi.waitFor(() =>
        expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn", turnId })),
      );
      expect(request.mock.calls.find(([method]) => method === "turn/start")?.[1]).toMatchObject({
        additionalContext: {
          "codexbun-computer": {
            value: selected
              ? expect.stringContaining(
                  "If a Computer interface needed for the task is not registered",
                )
              : expect.stringContaining("Do not call computer_use or browser_exec"),
          },
        },
      });
      const start = request.mock.calls.find(([method]) => method === "turn/start")?.[1];
      const guidanceText = JSON.stringify(start);
      const distinction =
        "computer_use handles desktop app windows; browser_exec handles browser pages.";
      if (selected) {
        expect(guidanceText).toContain("suggest a new desktop conversation that supports it");
        expect(guidanceText).toContain("Do not switch conversations automatically");
        expect(guidanceText).toContain(
          "Refusal, revoked access, or a failed call is not evidence that a tool is unregistered",
        );
        if (browser) {
          expect(guidanceText).toContain(distinction);
          expect(guidanceText).toContain(
            "An app name or background window alone does not identify a web page.",
          );
          expect(guidanceText).toContain("profile=fresh");
        } else expect(guidanceText).not.toContain("browser_exec");
      } else {
        expect(guidanceText).not.toContain(distinction);
        expect(guidanceText).not.toContain("suggest a new desktop conversation");
      }
      expect(selectedComputerContext).toHaveBeenCalledTimes(selected ? 1 : 0);
      if (selected) {
        const guidance = conversationInstructions.selectedComputer;
        expect(guidance).toContain("does not establish a browser share");
        expect(guidance).toContain("Respect approvals");
        expect(guidance).not.toMatch(/profile=fresh|page_info|list_windows/);
      }
      const invoke = (tool: string, args: object, callId = tool, namespace: string | null = null) =>
        callbacks.onDesktopToolCall!(
          { threadId, turnId, namespace, tool, arguments: args, callId },
          new AbortController().signal,
        );
      expect(await invoke("computer_step", {})).toBe(unavailableDesktopTool);
      expect(await invoke("daily_browser", { action: "discover" })).toBe(unavailableDesktopTool);
      const user = { profile: "user", actions: [{ action: "discover" }] };
      expect(await invoke("browser_exec", user, "foreign", "other")).toBe(unavailableDesktopTool);
      const owned = [
        ["computer_use", { action: "list_windows" }, "native"],
        ["browser_exec", { actions: [{ action: "page_info" }] }, "dedicated"],
        ["browser_exec", user, "ordinary"],
      ] as const;
      for (const [name, args, id] of owned) {
        const receipt = await invoke(name, args, id);
        if (selected && (browser || name === computerSpec.name))
          expect(receipt).toMatchObject({ success: true });
        else expect(receipt).toBe(unavailableDesktopTool);
        expect(await invoke(name, args, id)).toBe(receipt);
      }
      expect(call).toHaveBeenCalledTimes(selected ? (browser ? 3 : 1) : 0);
      callbacks.onNotification(completed(turnId));
      await sending;
      expect(await invoke("browser_exec", user)).toBe(unavailableDesktopTool);
    } finally {
      await session.close();
    }
  },
);

test("browser-only context does not imply a registered native interface", () => {
  const context = browserAvailabilityContext(new Set([browserSpec.name]), true);
  expect(context).toContain("profile=fresh");
  expect(context).not.toContain("computer_use");
});

test("writes opted-in Computer timing records to host stderr for the owned turn", async () => {
  const turnId = "private app-server turn";
  const { session, callbacks, onEvent } = await openSession(
    async ({ onNotification }) => {
      onNotification({
        method: "turn/started",
        params: { threadId, turn: { id: turnId, status: "inProgress" } },
      });
      return { turn: { id: turnId } };
    },
    false,
    undefined,
    undefined,
    threadId,
    {
      specs: [computerSpec, browserSpec],
      call: async () => new ComputerObservation("private OCR"),
    },
    { mode: "read-only", selected: true },
  );
  vi.stubEnv("CODEXBUN_COMPUTER_TIMINGS", "1");
  const output: string[] = [];
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
  try {
    const sending = session.sendMessage("private model prompt");
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn", turnId })),
    );
    await callbacks.onDesktopToolCall!(
      {
        threadId,
        turnId,
        tool: "computer_use",
        callId: "private tool call",
        arguments: { action: "capture" },
      },
      new AbortController().signal,
    );
    callbacks.onNotification(completed(turnId));
    await sending;
    const prefix = "codexbun.computer.timings ";
    const timingLines = output.filter((line) => line.startsWith(prefix));
    expect(timingLines.map((line) => JSON.parse(line.slice(prefix.length)).phase)).toEqual([
      "start",
      "first_notification",
      "tool_request",
      "tool_result",
      "finish",
    ]);
    expect(timingLines.join("")).not.toContain("private");
  } finally {
    stderr.mockRestore();
    vi.unstubAllEnvs();
    await session.close();
  }
});

test("computer approval pauses the owning turn probe until the workspace closes the card", async () => {
  const turnId = "approval-turn";
  const ref = { threadId, turnId, itemId: "computer-item", approvalKey: "card" };
  let observe: DesktopToolRequest["observeComputerApproval"];
  const { session, callbacks, request } = await openSession(
    async () => ({ turn: { id: turnId } }),
    false,
    undefined,
    undefined,
    threadId,
    {
      specs: [computerSpec],
      call: async (call) => {
        observe = call.observeComputerApproval;
        observe?.({
          type: "commandApprovalRequested",
          ...ref,
          cwd: workspace,
          command: "list_windows",
          reason: null,
          hasRuleSuggestion: false,
        });
        return new ComputerObservation("windows");
      },
    },
    { mode: "request-approval", selected: true },
  );
  vi.useFakeTimers();
  try {
    const sending = session.sendMessage("check windows");
    await vi.advanceTimersByTimeAsync(0);
    await callbacks.onDesktopToolCall!(
      {
        threadId,
        turnId,
        tool: "computer_use",
        callId: "computer-call",
        arguments: { action: "list_windows" },
      },
      new AbortController().signal,
    );
    expect(observe).toBeDefined();
    const probes = () => request.mock.calls.filter(([method]) => method === "thread/read").length;
    const before = probes();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(probes()).toBe(before);
    observe?.({ type: "commandApprovalClosed", ...ref });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(probes()).toBe(before + 1);
    callbacks.onNotification(completed(turnId));
    await sending;
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});
