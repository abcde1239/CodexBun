import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { verifyThreadPolicy } from "@host/codex/threads/threadPolicy.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThreadStore } from "@host/workspace/threads/store/threadStore.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
vi.mock("@host/codex/threads/threadPolicy.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/codex/threads/threadPolicy.ts")>()),
  verifyThreadPolicy: vi.fn(async () => "thread-1"),
}));

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
  vi.clearAllMocks();
});

const previewThreadId = "12345678-1234-1234-1234-123456789abc";

async function setup(
  mode?: "read-only" | "full-access",
  saved = false,
  userData?: string,
  computerEnabled?: () => boolean,
) {
  const events: DesktopConversationEvent[] = [];
  const workspacePath = saved ? realpathSync.native(process.cwd()) : process.cwd();
  let activeThreadId: string | null = null;
  const bind = vi.fn((_path: string, id: string) => {
    activeThreadId = id;
  });
  const store = {
    lastWorkspace: () => workspacePath,
    savedProjectSettings: () => undefined,
    projectThreads(path: string) {
      if (path !== workspacePath) throw new Error("Unregistered project");
      return {
        activeThreadId,
        threads: [
          { id: previewThreadId, title: "其他会话" },
          ...(activeThreadId ? [{ id: activeThreadId, title: "当前会话" }] : []),
        ],
      };
    },
    bind,
  } as unknown as ThreadStore;
  const reopen = () =>
    createWindowWorkspace(
      async () => [workspacePath],
      {
        onEvent: () => {},
        ...(computerEnabled && {
          computerWindowEnabled: computerEnabled,
          computerRuntime: {
            resolveDriver: vi.fn(),
            exclusive: vi.fn(),
          },
        }),
      },
      (event) => {
        events.push(event);
      },
      saved ? store : undefined,
      userData && join(userData, "local-chats"),
    );
  const host = reopen();
  close = () => host.close();
  let onNotification: Parameters<typeof openAppServer>[0]["onNotification"];
  let starts = 0;
  let steerReceipt = "turn-1";
  const request = vi.fn(
    async (method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (method === "turn/start") return { turn: { id: `turn-${++starts}` } };
      if (method === "turn/steer") return { turnId: steerReceipt };
      if (method === "thread/start" || method === "thread/resume") return { thread: { turns: [] } };
      if (method === "turn/interrupt") return {};
      throw new Error(`Unexpected request: ${method} ${Object.keys(params).join(",")}`);
    },
  );
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    onNotification = options.onNotification;
    return {
      request,
      close: () => Promise.resolve(),
      ...(computerEnabled && { computerProvider: () => ({ native: true }) }),
    } as Awaited<ReturnType<typeof openAppServer>>;
  });
  await host.selectWorkspace();
  await host.getConversationHistory({ workspacePath });
  const scope = { workspacePath, requestId: "first", threadId: "thread-1", turnId: "turn-1" };
  const waitForTurn = (requestId: string) =>
    vi.waitFor(() => {
      expect(
        events.filter((message) => message.requestId === requestId).map(({ event }) => event),
      ).toContainEqual(expect.objectContaining({ type: "turn" }));
    });
  host.submitMessage({
    workspacePath,
    requestId: scope.requestId,
    expectedThreadId: null,
    permissionMode: mode,
    text: "first",
  });
  await waitForTurn(scope.requestId);
  return {
    host,
    reopen,
    events,
    scope,
    request,
    bind,
    waitForTurn,
    setSteerReceipt: (id: string) => {
      steerReceipt = id;
    },
    finish: (status: string, turnId = scope.turnId, threadId = scope.threadId) =>
      onNotification?.({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status } },
      }),
  };
}

function turnStarts(request: { mock: { calls: [string, Record<string, unknown>][] } }) {
  return request.mock.calls.filter(([method]) => method === "turn/start");
}

describe("main chat follow-ups", () => {
  it("binds steer to the active workspace, request, thread and turn; checks its receipt without starting a turn", async () => {
    const { host, scope, request, setSteerReceipt } = await setup();
    for (const change of [
      { workspacePath: "other" },
      { requestId: "other" },
      { threadId: "other" },
      { turnId: "other" },
    ]) {
      await expect(host.steerTurn({ ...scope, ...change, text: "follow-up" })).rejects.toThrow();
      expect(() =>
        host.queueMessage({ ...scope, ...change, queuedRequestId: "wrong", text: "follow-up" }),
      ).toThrow();
    }
    expect(request.mock.calls.some(([method]) => method === "turn/steer")).toBe(false);
    await expect(host.steerTurn({ ...scope, text: "follow-up" })).resolves.toEqual({
      turnId: "turn-1",
    });
    expect(request).toHaveBeenCalledWith(
      "turn/steer",
      {
        threadId: scope.threadId,
        expectedTurnId: scope.turnId,
        input: [{ type: "text", text: "follow-up", text_elements: [] }],
      },
      expect.any(AbortSignal),
    );
    setSteerReceipt("different-turn");
    await expect(host.steerTurn({ ...scope, text: "check receipt" })).rejects.toThrow();
    expect(turnStarts(request)).toHaveLength(1);
  });

  it("waits for verified completion, uses the permission selected for each queued message, and cancels by original scope during FIFO drain", async () => {
    const { host, scope, request, finish, waitForTurn, events } = await setup("full-access");
    for (const id of ["second", "cancel", "third"])
      host.queueMessage({
        ...scope,
        queuedRequestId: id,
        text: id,
        permissionMode: id === "second" ? "full-access" : "read-only",
      });
    finish("completed", "other-turn");
    finish("completed", scope.turnId, "other-thread");
    expect(turnStarts(request)).toHaveLength(1);
    finish("completed");
    await waitForTurn("second");
    expect(request).toHaveBeenCalledWith(
      "thread/resume",
      expect.objectContaining({ threadId: scope.threadId }),
    );
    expect(vi.mocked(verifyThreadPolicy).mock.calls.map((call) => call[2])).toEqual([
      "full-access",
      "full-access",
    ]);
    const cancellation = { ...scope, queuedRequestId: "cancel" };
    expect(() => host.cancelQueuedMessage({ ...cancellation, turnId: "turn-2" })).toThrow();
    expect(host.cancelQueuedMessage(cancellation)).toEqual({ cancelled: true });
    finish("completed", "turn-2");
    await waitForTurn("third");
    expect(vi.mocked(verifyThreadPolicy).mock.lastCall?.[2]).toBe("read-only");
    expect(turnStarts(request).map(([, params]) => params.input)).toEqual(
      ["first", "second", "third"].map((text) => [{ type: "text", text, text_elements: [] }]),
    );
    expect(
      events
        .filter(({ event }) => event.type === "queuedMessageStarting")
        .map(({ requestId }) => requestId),
    ).toEqual(["second", "third"]);
  });

  // FIFO and cancellation coverage does not verify that edited rows reach the engine
  // in their new order with their original images and the existing read-only policy.
  it("edits queued input and moves it one position without losing images or changing policy", async () => {
    const { host, scope, request, finish, waitForTurn, events } = await setup("full-access");
    const image =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const second = { ...scope, queuedRequestId: "second" };
    const third = { ...scope, queuedRequestId: "third" };
    const fourth = { ...scope, queuedRequestId: "fourth" };
    host.queueMessage({ ...second, text: "second", images: [image] });
    host.queueMessage({ ...third, text: "third" });
    host.queueMessage({ ...fourth, text: "fourth" });
    expect(host.editQueuedMessage({ ...fourth, action: "up" })).toEqual({ updated: true });
    expect(host.editQueuedMessage({ ...second, action: "down" })).toEqual({ updated: true });
    expect(host.editQueuedMessage({ ...second, action: "edit", text: " \t" })).toEqual({
      updated: true,
    });
    expect(host.editQueuedMessage({ ...fourth, action: "edit", text: "edited fourth" })).toEqual({
      updated: true,
    });
    expect(turnStarts(request)).toHaveLength(1);

    finish("completed");
    await waitForTurn("fourth");
    expect(vi.mocked(verifyThreadPolicy).mock.calls.map((call) => call[2])).toEqual([
      "full-access",
      "read-only",
    ]);
    expect(() => host.editQueuedMessage({ ...fourth, action: "edit", text: "too late" })).toThrow();
    expect(() => host.editQueuedMessage({ ...fourth, action: "down" })).toThrow();
    expect(() =>
      host.editQueuedMessage({ ...third, requestId: "fourth", turnId: "turn-2", action: "up" }),
    ).toThrow();
    expect(host.editQueuedMessage({ ...third, action: "edit", text: "edited third" })).toEqual({
      updated: true,
    });
    finish("completed", "turn-2");
    await waitForTurn("second");
    finish("completed", "turn-3");
    await waitForTurn("third");

    expect(turnStarts(request).map(([, params]) => params.input)).toEqual([
      [{ type: "text", text: "first", text_elements: [] }],
      [{ type: "text", text: "edited fourth", text_elements: [] }],
      expect.arrayContaining([expect.objectContaining({ type: "image", url: image })]),
      [{ type: "text", text: "edited third", text_elements: [] }],
    ]);
    expect(
      events
        .filter(({ event }) => event.type === "queuedMessageStarting")
        .map(({ requestId }) => requestId),
    ).toEqual(["fourth", "second", "third"]);
  });

  it("rejects invalid queue edits without changing the text or send order", async () => {
    const { host, scope, request, finish, waitForTurn } = await setup();
    const second = { ...scope, queuedRequestId: "second" };
    const third = { ...scope, queuedRequestId: "third" };
    host.queueMessage({ ...second, text: "second" });
    host.queueMessage({ ...third, text: "third" });
    for (const change of [
      { workspacePath: "other" },
      { requestId: "other" },
      { threadId: "other" },
      { turnId: "other" },
      { queuedRequestId: "other" },
      { queuedRequestId: " second " },
      { queuedRequestId: "" },
    ]) {
      expect(() =>
        host.editQueuedMessage({ ...second, ...change, action: "edit", text: "forged" }),
      ).toThrow();
    }
    expect(() => host.editQueuedMessage({ ...second, action: "up" })).toThrow();
    expect(() => host.editQueuedMessage({ ...third, action: "down" })).toThrow();
    expect(() => host.editQueuedMessage({ ...second, action: "invalid" as never })).toThrow();
    for (const text of ["second", " \t\n", 42 as never]) {
      expect(() => host.editQueuedMessage({ ...second, action: "edit", text })).toThrow();
    }

    finish("completed");
    await waitForTurn("second");
    finish("completed", "turn-2");
    await waitForTurn("third");
    expect(turnStarts(request).map(([, params]) => params.input)).toEqual(
      ["first", "second", "third"].map((text) => [{ type: "text", text, text_elements: [] }]),
    );
  });

  // Follow-up tests cover FIFO alone; this also races an independent history read against transfer.
  it("scopes preview to the active owner, preserves the selected session and FIFO, and rejects a late reply", async () => {
    const { host, scope, request, bind, events, finish, waitForTurn } = await setup(
      undefined,
      true,
    );
    for (const id of ["second", "third"])
      host.queueMessage({ ...scope, queuedRequestId: id, text: id });
    const preview = {
      kind: "read",
      owner: scope,
      peekId: "preview",
      threadId: previewThreadId,
    } as const;
    const openServer = vi.mocked(openAppServer);
    const before = openServer.mock.calls.length;
    for (const change of [
      { workspacePath: "other" },
      { requestId: "other" },
      { threadId: "other" },
      { turnId: "other" },
    ]) {
      await expect(
        host.peekWorkspaceThread({ ...preview, owner: { ...scope, ...change } }),
      ).rejects.toThrow();
    }
    expect(openServer.mock.calls).toHaveLength(before);

    const thread = {
      id: previewThreadId,
      cwd: scope.workspacePath,
      source: "appServer",
      originator: "codexBun",
      ephemeral: false,
      archived: false,
      turns: [
        {
          id: "restored",
          status: "completed",
          items: [
            { type: "userMessage", id: "prompt", content: [{ type: "text", text: "B prompt" }] },
            { type: "agentMessage", id: "reply", text: "B reply" },
          ],
        },
      ],
    };
    let deferRead = false;
    let deliver = () => {};
    let signal: AbortSignal | undefined;
    const closePreview = vi.fn(async () => {});
    const previewRequest = vi.fn(async (method: string) => {
      if (method === "thread/list") return { data: [thread] };
      if (method !== "thread/read") throw new Error(`Unexpected preview method: ${method}`);
      if (deferRead)
        await new Promise<void>((resolve) => {
          deliver = resolve;
        });
      return { thread };
    });
    const openPreview: typeof openAppServer = async (options) => {
      expect(options).toMatchObject({ purpose: "thread-preview", workspace: scope.workspacePath });
      signal = options.signal;
      return { request: previewRequest, close: closePreview };
    };
    openServer.mockImplementationOnce(openPreview).mockImplementationOnce(openPreview);
    await expect(host.peekWorkspaceThread(preview)).resolves.toEqual({
      kind: "read",
      turns: [
        { turnId: "restored", prompt: "B prompt", replies: [{ id: "reply", text: "B reply" }] },
      ],
    });
    expect(previewRequest.mock.calls.map(([method]) => method)).toEqual([
      "thread/list",
      "thread/read",
    ]);
    expect(previewRequest).toHaveBeenCalledWith("thread/read", {
      threadId: previewThreadId,
      includeTurns: true,
    });
    expect(closePreview).toHaveBeenCalledTimes(1);
    expect(bind.mock.calls).toEqual([[scope.workspacePath, scope.threadId, "first"]]);
    expect(turnStarts(request)).toHaveLength(1);

    deferRead = true;
    const reading = host.peekWorkspaceThread({ ...preview, peekId: "late" });
    const stale = expect(reading).rejects.toThrow();
    await vi.waitFor(() => expect(previewRequest).toHaveBeenCalledTimes(4));
    try {
      await host.peekWorkspaceThread({
        kind: "cancel",
        owner: { ...scope, requestId: "other" },
        peekId: "late",
      });
      expect(signal?.aborted).toBe(false);
      finish("completed");
      await waitForTurn("second");
      expect(signal?.aborted).toBe(true);
    } finally {
      // Simulate a transport that still resolves after cancellation.
      deliver();
      await stale;
    }
    expect(closePreview).toHaveBeenCalledTimes(2);
    finish("completed", "turn-2");
    await waitForTurn("third");
    expect(turnStarts(request).map(([, params]) => params.input)).toEqual(
      ["first", "second", "third"].map((text) => [{ type: "text", text, text_elements: [] }]),
    );
    expect(
      events
        .filter(({ event }) => event.type === "queuedMessageStarting")
        .map(({ requestId }) => requestId),
    ).toEqual(["second", "third"]);
  });

  // The in-memory FIFO tests do not verify that a new window can recover the same
  // disk-backed rows, or that a second window cannot claim one while it is live.
  it("reopens an interrupted queue as paused and sends a matching row only once", async () => {
    const userData = mkdtempSync(join(tmpdir(), "codexbun-queue-"));
    let reopened: ReturnType<typeof createWindowWorkspace> | undefined;
    try {
      const { host, reopen, scope, request, events, finish, waitForTurn } = await setup(
        undefined,
        true,
        userData,
      );
      const { workspacePath, threadId } = scope;
      const route = { workspacePath, threadId };
      for (const id of ["keep", "resend", "cancel"])
        host.queueMessage({ ...scope, queuedRequestId: id, text: id });
      host.editQueuedMessage({ ...scope, queuedRequestId: "resend", action: "up" });
      host.editQueuedMessage({
        ...scope,
        queuedRequestId: "resend",
        action: "edit",
        text: "修改后",
      });
      host.cancelQueuedMessage({ ...scope, queuedRequestId: "cancel" });

      const observer = reopen();
      try {
        expect(observer.listRecoveredQueue(route)).toEqual([]);
        expect(() => observer.removeRecoveredQueue({ ...route, id: "resend" })).toThrow();
      } finally {
        await observer.close();
      }
      finish("interrupted");
      await vi.waitFor(() =>
        expect(events.some(({ event }) => event.type === "queuedMessageAbandoned")).toBe(true),
      );
      await host.close();
      close = undefined;

      const next = (reopened = reopen());
      await next.getConversationHistory({ workspacePath });
      expect(next.listRecoveredQueue(route).map(({ id, text }) => [id, text])).toEqual([
        ["resend", "修改后"],
        ["keep", "keep"],
      ]);
      expect(() => next.listRecoveredQueue({ ...route, threadId: previewThreadId })).toThrow();
      expect(turnStarts(request)).toHaveLength(1);
      const manual = {
        workspacePath,
        expectedThreadId: threadId,
        requestId: "manual-resend",
        recoveredQueueId: "resend",
        text: "修改后",
      };
      expect(() => next.submitMessage({ ...manual, text: "错误内容" })).toThrow();
      expect(() =>
        next.submitMessage({ ...manual, expectedThreadId: "other", permissionMode: "full-access" }),
      ).toThrow();
      expect(next.submitMessage({ ...manual, permissionMode: "full-access" })).toEqual({
        requestId: manual.requestId,
      });
      await waitForTurn(manual.requestId);
      expect(vi.mocked(verifyThreadPolicy).mock.lastCall?.[2]).toBe("full-access");
      finish("completed", "turn-2");
      await vi.waitFor(() =>
        expect(
          events.some(
            ({ requestId, event }) => requestId === manual.requestId && event.type === "completed",
          ),
        ).toBe(true),
      );
      expect(next.listRecoveredQueue(route).map(({ id }) => id)).toEqual(["keep"]);
      expect(() => next.submitMessage({ ...manual, requestId: "retry" })).toThrow();
      expect(next.removeRecoveredQueue({ ...route, id: "keep" })).toEqual({ removed: true });
      expect(next.listRecoveredQueue(route)).toEqual([]);
      expect(turnStarts(request).map(([, params]) => params.input)).toEqual(
        ["first", "修改后"].map((text) => [{ type: "text", text, text_elements: [] }]),
      );
    } finally {
      await reopened?.close();
      await close?.();
      close = undefined;
      rmSync(userData, { recursive: true, force: true });
    }
  });

  it.each(["failed", "interrupted"])(
    "abandons the queue after %s and never replays it on a later success",
    async (status) => {
      const { host, scope, events, request, finish, waitForTurn } = await setup();
      const queued = { ...scope, queuedRequestId: "queued" };
      host.queueMessage({ ...queued, text: "never send" });
      expect(
        host.editQueuedMessage({ ...queued, action: "edit", text: "still never send" }),
      ).toEqual({
        updated: true,
      });
      finish(status);
      await vi.waitFor(() =>
        expect(events).toContainEqual({
          workspacePath: scope.workspacePath,
          requestId: "queued",
          event: { type: "queuedMessageAbandoned", origin: scope },
        }),
      );
      expect(() => host.cancelQueuedMessage(queued)).toThrow();
      expect(() =>
        host.editQueuedMessage({ ...queued, action: "edit", text: "too late" }),
      ).toThrow();
      host.submitMessage({
        workspacePath: scope.workspacePath,
        requestId: "manual",
        text: "manual",
      });
      await waitForTurn("manual");
      finish("completed", "turn-2");
      await vi.waitFor(() =>
        expect(
          events.some(
            ({ requestId, event }) => requestId === "manual" && event.type === "completed",
          ),
        ).toBe(true),
      );
      expect(turnStarts(request)).toHaveLength(2);
      expect(events.some(({ event }) => event.type === "queuedMessageStarting")).toBe(false);
    },
  );
});

it.each(["live", "edited", "revoked"])("queued Computer authority: %s", async (status) => {
  let enabled = true;
  const { host, scope, request, finish, waitForTurn, events } = await setup(
    "full-access",
    true,
    undefined,
    () => enabled,
  );
  const row = { ...scope, queuedRequestId: "queued-computer" };
  host.queueMessage({
    ...row,
    permissionMode: "full-access",
    text: "请 @Computer 查看窗口",
    computerUse: true,
  });
  if (status === "edited")
    host.editQueuedMessage({ ...row, action: "edit", text: "@Computer 普通文本" });
  if (status === "revoked") enabled = false;
  finish("completed");
  if (!enabled) {
    await vi.waitFor(() =>
      expect(events.some((m) => m.event.type === "queuedMessageAbandoned")).toBe(true),
    );
    expect(turnStarts(request)).toHaveLength(1);
    return;
  }
  await waitForTurn(row.queuedRequestId);
  expect(turnStarts(request)).toHaveLength(2);
  const [, [, queuedTurn]] = turnStarts(request);
  expect(queuedTurn.additionalContext).toMatchObject({
    "codexbun-computer": {
      kind: "application",
      value: expect.stringContaining(
        status === "live"
          ? "Computer is explicitly selected for this turn."
          : "Computer is not selected for this turn.",
      ),
    },
  });
  finish("completed", "turn-2");
});

it.runIf(process.platform === "win32").each([
  { blockedMethod: "thread/resume", withAttachment: false },
  { blockedMethod: "account/read", withAttachment: false },
  { blockedMethod: "account/read", withAttachment: true },
])(
  "pauses the queued Computer message if disabled during $blockedMethod (attachment: $withAttachment)",
  async ({ blockedMethod, withAttachment }) => {
    const userData = mkdtempSync(join(tmpdir(), "codexbun-computer-queue-"));
    let enabled = true;
    const gate = Promise.withResolvers<void>();
    try {
      const { host, scope, request, finish, events } = await setup(
        "read-only",
        true,
        userData,
        () => enabled,
      );
      const receipt = { thread: { turns: [] }, model: "gpt-6.2-sol", modelProvider: "openai" };
      request.mockImplementationOnce(async (method) => {
        expect(method).toBe("thread/resume");
        if (method === blockedMethod) await gate.promise;
        return receipt;
      });
      if (blockedMethod === "account/read")
        request.mockImplementationOnce(async (method) => {
          expect(method).toBe(blockedMethod);
          await gate.promise;
          return { account: { type: "chatgpt" } };
        });
      const queuedRequestId = "queued-revoked-during-start";
      const text = "请 @Computer 查看窗口";
      const attachments = withAttachment
        ? [{ name: "sample.txt", mimeType: "text/plain", base64: "dGVzdA==" }]
        : undefined;
      host.queueMessage({
        ...scope,
        queuedRequestId,
        permissionMode: "full-access",
        text,
        computerUse: true,
        attachments,
      });
      finish("completed");
      await vi.waitFor(() =>
        expect(request.mock.calls.some(([method]) => method === blockedMethod)).toBe(true),
      );
      enabled = false;
      gate.resolve();
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({
            requestId: queuedRequestId,
            event: expect.objectContaining({
              type: "error",
              submissionRejected: true,
              message: "电脑操控已关闭或会话已切换。",
            }),
          }),
        ),
      );
      expect(turnStarts(request)).toHaveLength(1);
      expect(events.some(({ event }) => event.type === "queuedMessageStarting")).toBe(false);
      expect(
        host.listRecoveredQueue({ workspacePath: scope.workspacePath, threadId: scope.threadId }),
      ).toMatchObject([{ id: queuedRequestId, text, ...(attachments && { attachments }) }]);
    } finally {
      gate.resolve();
      await close?.();
      close = undefined;
      rmSync(userData, { recursive: true, force: true });
    }
  },
);
