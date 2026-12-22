import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, parse, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import {
  fetchProjectThreads,
  readProjectThreadHistory,
} from "@host/codex/threads/projectThreads.ts";
import * as composerResources from "@host/codex/resources/composerResources.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { mobileApprovals } from "@host/app/mobile/approvals.ts";
import { computerApprovalWireVersion } from "@codexbun/mobile-protocol/computerApproval";
import { responseFeed } from "@host/app/mobile/responseFeed.ts";
import { ComputerObservation } from "@host/platform/toolContract.ts";
import type { VerifiedNativeWindow } from "@host/platform/windows/nativeWindowIdentity.ts";
import { createComputerSessionGrants } from "@host/workspace/turns/computerSessionGrants.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import type { ComputerRuntime } from "@host/workspace/turns/computerTurn.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";

const browserFacts =
  "When navigation is permitted, open ordinary user-supplied URLs with browser_exec profile=fresh without probing the extension first. Navigation can be batched with same-page reads. If the task relies on an existing sign-in, a specific tab, or established sharing, keep that context rather than switching to fresh. " +
  "New isolated browser sessions default to a fresh, headless profile without existing browser data. At turn start, no extension tab has been verified for this turn. Users can share an existing signed-in tab via Share tab in the CodexBun Chrome extension. Sharing does not replace approval. " +
  "At turn start, daily Chrome has no verified candidates; if no candidates have been observed this turn, discover takes no IDs, even if the user supplied them." +
  " computer_use handles desktop app windows; browser_exec handles browser pages. An app name or background window alone does not identify a web page. Nor does it establish sharing. Without evidence of a web page, computer_use list_windows supports read-only discovery by app name.";
const promptUnavailable =
  "Interactive extension sharing and resume prompts are unavailable in this turn.";

const nativeCall = vi.hoisted(() =>
  vi.fn<(action: Record<string, unknown>, signal: AbortSignal) => Promise<ComputerObservation>>(),
);
const nativeFixture = vi.hoisted(() => ({
  useRealBridge: false,
  verifyWindow:
    vi.fn<(pid: number, windowId: number) => Promise<VerifiedNativeWindow | undefined>>(),
}));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
vi.mock("@host/tools/computer/nativeSession.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@host/tools/computer/nativeSession.ts")>();
  return {
    ...actual,
    createNativeSession: (options: Parameters<typeof actual.createNativeSession>[0]) => {
      const native = actual.createNativeSession({
        ...options,
        verifyWindow: nativeFixture.verifyWindow,
      });
      return nativeFixture.useRealBridge ? native : { ...native, call: nativeCall };
    },
  };
});

vi.mock("@host/codex/client/conversation.ts", () => ({ openConversation: vi.fn() }));

vi.mock("@host/codex/threads/projectThreads/discovery.ts", () => ({
  fetchIndexedThreads(
    path: string,
    binary: string | undefined,
    signal: AbortSignal,
    projectId?: string,
  ) {
    return fetchProjectThreads(path, binary, signal, undefined, undefined, false, projectId);
  },
  startWindowProjectThreadScan(
    path: string,
    binary: string | undefined,
    signal: AbortSignal,
    projectId?: string,
  ) {
    const rows = fetchProjectThreads(path, binary, signal, undefined, undefined, false, projectId);
    return { rows, settled: rows.then(() => {}) };
  },
}));

vi.mock("@host/codex/threads/projectThreads.ts", () => ({
  fetchProjectThreads: vi.fn(async () => []),
  readProjectThreadHistory: vi.fn(),
}));

beforeEach(() => {
  nativeCall.mockReset().mockResolvedValue(new ComputerObservation("observed"));
  nativeFixture.useRealBridge = false;
  nativeFixture.verifyWindow.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.mocked(fetchProjectThreads).mockReset().mockResolvedValue([]);
  vi.mocked(readProjectThreadHistory).mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function gate<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type SteerTurn = Awaited<ReturnType<typeof openConversation>>["steerTurn"];

function mockSession(threadId: string) {
  return {
    threadId,
    steerTurn: vi.fn<SteerTurn>(),
    history: [
      {
        threadId,
        turnId: `turn-${threadId}`,
        prompt: threadId,
        status: "completed" as const,
        events: [],
      },
    ],
    sendMessage: vi.fn(async (_text: string) => {}),
    revertForEdit: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    interruptTurn: vi.fn(),
    decideCommandApproval: vi.fn(),
    decideFileApproval: vi.fn(),
    answerPlanQuestion: vi.fn(),
    listMcpDirectory: vi.fn(async () => []),
    verifyComposerResources: vi.fn(),
  };
}

test.each([false, true])(
  "folder picker with no active project preserves history (explicit new chat: %s)",
  async (newChat) => {
    const { store, project, other, clean, host: initial } = indexedWorkspace();
    await initial.close();
    store.select(other);
    store.bind(other, "prior-thread", "Prior chat");
    store.select(project);
    // A saved directory remains in the registry, but its removal leaves no active project.
    rmdirSync(project);
    const pick = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([other]);
    const open = vi
      .mocked(openConversation)
      .mockReset()
      .mockResolvedValue(mockSession("prior-thread"));
    const host = createWindowWorkspace(pick, undefined, undefined, store);
    try {
      const selection = newChat ? { threadId: null } : undefined;
      expect(host.getWorkspace()).toBeNull();
      expect(await host.selectWorkspace(selection)).toBeNull();
      expect(store.projectThreads(other).activeThreadId).toBe("prior-thread");
      const chosen = await host.selectWorkspace(selection);
      expect(chosen?.path).toBe(other);
      expect(await host.listWorkspaceThreads({ workspacePath: other })).toEqual({
        activeThreadId: newChat ? null : "prior-thread",
        threads: [{ id: "prior-thread", title: "Prior chat" }],
      });
      expect(open).not.toHaveBeenCalled();
      const history = await host.getConversationHistory({ workspacePath: other });
      if (newChat) {
        expect(history).toEqual([]);
        expect(open).not.toHaveBeenCalled();
      } else {
        expect(history).toEqual(mockSession("prior-thread").history);
        expect(open).toHaveBeenCalledOnce();
      }
    } finally {
      await host.close();
      clean();
    }
  },
);

function indexedWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "codexbun-thread-nav-"));
  const project = join(root, "one"),
    other = join(root, "two");
  mkdirSync(project);
  mkdirSync(other);
  const store = createThreadStore(join(root, "index"));
  store.select(project);
  const pick = vi.fn<() => Promise<string[]>>();
  const host = createWindowWorkspace(pick, undefined, undefined, store);
  return {
    project,
    other,
    store,
    pick,
    host,
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}

function createComputerRuntimeStub() {
  return {
    resolveDriver: vi.fn(async () => "fixture-driver"),
    exclusive: vi.fn<ComputerRuntime["exclusive"]>(async (signal, execute) => {
      signal.throwIfAborted();
      await execute(signal);
    }),
  } satisfies ComputerRuntime;
}

function engineComputerSession(
  id: string,
  actions: unknown[] = [{ action: "capture", mode: "ax" }],
  computerConnection?: string,
  includeVerifiedPolicy = false,
) {
  const session = mockSession(id);
  let seq = 0;
  const recipientSignal = new AbortController().signal;
  session.sendMessage.mockImplementation(async () => {
    const options = vi.mocked(openConversation).mock.calls.at(-1)![0];
    const turnId = `engine-turn-${++seq}`;
    const ids = { threadId: id, turnId };
    options.onEvent({ type: "turn", ...ids });
    try {
      const computerTool = options.computerTool;
      if (computerTool && options.computerSelected?.())
        for (const [i, args] of actions.entries())
          await computerTool.call(
            {
              ...ids,
              name: "computer_use",
              arguments: args,
              callId: `call-${i}`,
              computerRecipient: {
                id: "fixture:provider-model",
                label: "Fixture model",
                reusable: true,
                ...(computerConnection && { sessionId: computerConnection }),
              },
              ...(computerConnection && { computerRecipientSignal: recipientSignal }),
              ...(includeVerifiedPolicy && { computerPermissionMode: options.mode }),
            },
            new AbortController().signal,
          );
      options.onEvent({ type: "completed", ...ids });
    } catch {
      options.onEvent({ type: "interrupted", ...ids });
    }
  });
  return session;
}

test.runIf(process.platform === "win32")(
  "mobile command approval binds a blank chat, notifies once and cannot authorize another action",
  async () => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const session = engineComputerSession(id);
    vi.mocked(openConversation).mockReset().mockResolvedValue(session);
    const notices = responseFeed(store);
    const pending = mobileApprovals({
      decideCommandApproval: (a) => host.decideCommandApproval(a),
    });
    const publish = vi.fn();
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        computerWindowEnabled: () => true,
        computerRuntime: createComputerRuntimeStub(),
      },
      (message) => {
        pending.observe(message);
        notices.observe(message);
        publish(message);
      },
      store,
    );
    try {
      await host.getConversationHistory({ workspacePath: project });
      const submit = {
        requestId: "blank-calculator",
        workspacePath: project,
        expectedThreadId: null,
        computerUse: true,
        permissionMode: "request-approval",
        text: "@computer 用计算器算 6 × 7",
      } as const;
      host.submitMessage(submit);
      await vi.waitFor(() =>
        expect(pending.list(project, id, computerApprovalWireVersion)).toHaveLength(1),
      );
      const approval = pending.list(project, id, computerApprovalWireVersion)[0]!;
      expect(approval.kind).toBe("command");
      expect(approval.computerApproval).toMatchObject({
        recipient: "Fixture model",
        capabilities: ["read"],
        scopes: ["once"],
      });
      expect(store.projectThreads(project)).toMatchObject({
        activeThreadId: id,
        threads: [{ id, title: submit.text }],
      });
      expect(notices.snapshot(true).events.some((n) => n.status === "commandApproval")).toBe(true);
      const once = { version: 1, scope: "once" };
      expect(() =>
        pending.decide(project, "other", approval.id, once, computerApprovalWireVersion),
      ).toThrow();
      expect(() =>
        pending.decide(
          project,
          id,
          approval.id,
          { ...once, scope: "chat" },
          computerApprovalWireVersion,
        ),
      ).toThrow();
      expect(nativeCall).not.toHaveBeenCalled();
      pending.decide(project, id, approval.id, once, computerApprovalWireVersion);
      expect(() =>
        pending.decide(project, id, approval.id, once, computerApprovalWireVersion),
      ).toThrow();
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(nativeCall).toHaveBeenCalledOnce();
      expect(publish.mock.lastCall?.[0].event).toMatchObject({
        type: "completed",
        threadId: id,
        turnId: "engine-turn-1",
      });
      host.submitMessage({ ...submit, requestId: "existing-calculator", expectedThreadId: id });
      await vi.waitFor(() =>
        expect(pending.list(project, id, computerApprovalWireVersion)).toHaveLength(1),
      );
      pending.decide(
        project,
        id,
        pending.list(project, id, computerApprovalWireVersion)[0]!.id,
        "decline",
      );
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(publish.mock.lastCall?.[0].event.type).toBe("interrupted");
      expect(nativeCall).toHaveBeenCalledOnce();
      expect(session.sendMessage).toHaveBeenCalledTimes(2);
    } finally {
      await host.close();
      clean();
    }
  },
);

test.runIf(process.platform === "win32").each(["main", "side"])(
  "%s chat reuses discovery consent on the same connection, but not after revocation or disconnect",
  async (lane) => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const connections: Array<{
      close: () => Promise<void>;
      signal: AbortSignal;
    }> = [];
    const observedContext: Array<string | undefined> = [];
    let sequence = 0;
    let changedEnginePolicy = false;
    let offerMemory = false;
    const open = vi
      .mocked(openConversation)
      .mockReset()
      .mockImplementation(async (options) => {
        const connection = new AbortController();
        const session = mockSession(id);
        const sessionId = `fixture-connection-${connections.length + 1}`;
        connections.push({ close: session.close, signal: connection.signal });
        session.close.mockImplementation(async () => connection.abort());
        session.sendMessage.mockImplementation(async () => {
          connection.signal.throwIfAborted();
          const tools = new Set(options.computerTool!.specs.map(({ name }) => name));
          observedContext.push(options.instructions?.selectedComputerContext?.(tools));
          const turnId = `engine-turn-${++sequence}`;
          const ids = { threadId: id, turnId };
          options.onEvent({ type: "turn", ...ids });
          const result = options.computerTool!.call(
            {
              ...ids,
              name: "computer_use",
              arguments: { action: "list_windows", app: "Calculator" },
              callId: `call-${turnId}`,
              computerRecipient: { id: sessionId, sessionId, label: "Fixture model" },
              computerRecipientSignal: connection.signal,
            },
            connection.signal,
          );
          if (options.computerSelected?.()) await result;
          else await expect(result).rejects.toMatchObject({ code: "not_allowed" });
          options.onEvent({ type: "completed", ...ids });
        });
        return Object.assign(session, { isDisconnected: () => connection.signal.aborted });
      });
    const grants = createComputerSessionGrants();
    const published = vi.fn<(event: DesktopConversationEvent) => void>();
    const desktopPrompt = vi.fn(async () => false);
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        computerWindowEnabled: () => true,
        confirmDesktopAction: desktopPrompt,
        readEngineOverrides: () => ({
          ...(changedEnginePolicy ? { web_search: "disabled" as const } : {}),
          ...(offerMemory ? { native_memory: "offer" as const } : {}),
        }),
        computerSessionGrants: grants,
        computerRuntime: createComputerRuntimeStub(),
      },
      published,
      store,
    );
    const request = {
      workspacePath: project,
      computerUse: true,
      permissionMode: "request-approval",
      text: "@Computer 查找计算器窗口",
    } as const;
    function send(requestId: string, expectedThreadId: string | null = id, selected = true) {
      const args = {
        ...request,
        computerUse: selected ? (true as const) : undefined,
        requestId,
        expectedThreadId,
      };
      if (lane === "side") return host.sendSideChat({ ...args, conversationId: "test-side" });
      host.submitMessage(args);
      return vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
    }
    function pending(requestId: string) {
      return published.mock.calls.find(
        ([message]) =>
          message.requestId === requestId && message.event.type === "commandApprovalRequested",
      )?.[0].event;
    }
    async function approve(requestId: string, scope: "session" | "once") {
      await vi.waitFor(() => expect(pending(requestId)).toBeDefined());
      const event = pending(requestId);
      if (event?.type !== "commandApprovalRequested") throw new Error("Expected scoped approval");
      expect(event.computerApproval?.scopes).toContain(scope);
      expect(
        host.decideCommandApproval({
          workspacePath: project,
          requestId,
          threadId: event.threadId,
          turnId: event.turnId,
          itemId: event.itemId,
          approvalKey: event.approvalKey,
          decision: "accept",
          computerApproval: { version: 1, scope },
        }),
      ).toEqual({ answered: true });
    }
    try {
      await host.getConversationHistory({ workspacePath: project });
      const first = send("discover-1", null);
      await vi.waitFor(() => expect(pending("discover-1")).toBeDefined());
      expect(nativeCall).not.toHaveBeenCalled();
      expect(grants.list()).toEqual([]);
      expect(store.computerTaskGrants.list().rows).toEqual([]);
      await approve("discover-1", "session");
      await first;
      const [grant] = grants.list();
      expect(grant).toMatchObject({
        scope: "session",
        capability: "discover-titles",
        threadId: id,
      });
      expect(store.computerTaskGrants.list().rows).toEqual([]);
      await send("ordinary", id, false);
      expect(nativeCall).toHaveBeenCalledOnce();
      expect(grants.list()).toEqual([grant]);
      expect(pending("ordinary")).toBeUndefined();
      await send("discover-2");
      expect(nativeCall).toHaveBeenCalledTimes(2);
      expect(open).toHaveBeenCalledTimes(1);
      expect(pending("discover-2")).toBeUndefined();
      expect(connections[0]?.signal.aborted).toBe(false);

      expect(grants.revoke({ id: grant!.id })).toBe(true);
      const third = send("discover-3");
      await approve("discover-3", "session");
      await third;
      expect(nativeCall).toHaveBeenCalledTimes(3);
      expect(grants.list()).toHaveLength(1);
      await connections[0]!.close();
      expect(grants.list()).toEqual([]);

      const fourth = send("discover-4");
      await approve("discover-4", "session");
      await fourth;
      const expectedContext =
        lane === "side" ? `${browserFacts} ${promptUnavailable}` : browserFacts;
      expect(observedContext).toEqual([
        expectedContext,
        undefined,
        expectedContext,
        expectedContext,
        expectedContext,
      ]);
      expect(desktopPrompt).not.toHaveBeenCalled();
      expect(nativeCall).toHaveBeenCalledTimes(4);
      expect(open).toHaveBeenCalledTimes(2);
      expect(open.mock.lastCall?.[0].resumeThreadId).toBe(id);
      expect(grants.list()).toHaveLength(1);

      changedEnginePolicy = true;
      const fifth = send("discover-5");
      await approve("discover-5", "once");
      await fifth;
      expect(nativeCall).toHaveBeenCalledTimes(5);
      expect(open).toHaveBeenCalledTimes(3);
      expect(open.mock.lastCall?.[0].engineOverrides).toEqual({ web_search: "disabled" });
      expect(connections[1]?.signal.aborted).toBe(true);
      expect(grants.list()).toEqual([]);
      if (lane === "main") {
        for (const value of [true, false]) {
          offerMemory = value;
          const key = value ? "discover-6" : "discover-7";
          const next = send(key);
          await approve(key, "once");
          await next;
          expect(open.mock.lastCall?.[0].engineOverrides?.native_memory).toBe(
            value ? "offer" : undefined,
          );
        }
        expect(open).toHaveBeenCalledTimes(5);
      }
    } finally {
      grants.close();
      await host.close();
      clean();
    }
  },
);
test.runIf(process.platform === "win32")(
  "mobile automatic Computer review stays in the originating chat",
  async () => {
    const { store, project, clean, host: initial } = indexedWorkspace();
    await initial.close();
    const visible = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const phone = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    for (const id of [phone, visible]) {
      store.activate(project, null);
      store.bind(project, id);
    }
    vi.mocked(readProjectThreadHistory).mockResolvedValue([]);
    const inbox = mobileApprovals({});
    const review = vi.fn(async () => "allow" as const);
    const desktopPrompt = vi.fn(async () => false);
    const observedContext = vi.fn<(value: string | undefined) => void>();
    const grants = createComputerSessionGrants();
    const events: DesktopConversationEvent[] = [];
    vi.mocked(openConversation)
      .mockReset()
      .mockImplementation(async (options) => {
        const id = options.resumeThreadId!;
        const session = mockSession(id);
        if (id !== phone) return session;
        const owner = new AbortController();
        session.close.mockImplementation(async () => owner.abort());
        session.sendMessage.mockImplementation(async () => {
          const tools = new Set(options.computerTool!.specs.map(({ name }) => name));
          observedContext(options.instructions?.selectedComputerContext?.(tools));
          const ref = { threadId: id, turnId: "mobile-auto-review-turn" };
          options.onEvent({ type: "turn", ...ref });
          await options.computerTool!.call(
            {
              ...ref,
              name: "computer_use",
              callId: "mobile-auto-review-call",
              arguments: { action: "list_windows", app: "Calculator" },
              computerRecipient: {
                id: "phone-recipient",
                sessionId: "phone-connection",
                label: "Task model",
              },
              computerRecipientSignal: owner.signal,
              computerPermissionMode: "auto-review",
              computerActionReview: { model: "Review model", run: review },
            },
            owner.signal,
          );
          options.onEvent({ type: "completed", ...ref });
        });
        return Object.assign(session, {
          isDisconnected: () => owner.signal.aborted,
          computerRecipientLifetime: () => owner.signal,
        });
      });
    const host = createConcurrentWindowWorkspace(
      async () => [],
      {
        onEvent() {},
        computerWindowEnabled: () => true,
        computerSessionGrants: grants,
        computerRuntime: createComputerRuntimeStub(),
        confirmDesktopAction: desktopPrompt,
        mobileComputerReviewerBinding: async () => "paired-phone",
        confirmMobileComputerReview: (path, thread, request, signal, current) =>
          inbox.confirmComputerReview(
            path,
            thread,
            request.title,
            request.message,
            signal,
            current,
          ),
      },
      (event) => events.push(event),
      store,
    );
    try {
      await host.getConversationHistory({ workspacePath: project });
      host.submitMessage(
        {
          workspacePath: project,
          requestId: "phone-review",
          expectedThreadId: phone,
          computerUse: true,
          permissionMode: "auto-review",
          text: "@Computer 查找计算器窗口",
        },
        "mobile",
      );
      await vi.waitFor(() => expect(inbox.list(project, phone)).toHaveLength(1));
      expect(observedContext).toHaveBeenCalledExactlyOnceWith(
        `${browserFacts} ${promptUnavailable}`,
      );
      expect(inbox.list(project, visible)).toEqual([]);
      expect(review).not.toHaveBeenCalled();
      expect(nativeCall).not.toHaveBeenCalled();
      const [row] = inbox.list(project, phone);
      expect(row.details).toMatch(/^选择「允许一次」将确认本聊天在当前连接内的委托/);
      expect(row.details).toContain("Review model");
      inbox.decide(project, phone, row.id, "accept");
      await vi.waitFor(() =>
        expect(
          events.some(
            ({ requestId, event }) => requestId === "phone-review" && event.type === "completed",
          ),
        ).toBe(true),
      );
      expect(review).toHaveBeenCalledOnce();
      expect(nativeCall).toHaveBeenCalledOnce();
      expect(desktopPrompt).not.toHaveBeenCalled();
      expect(host.mobileSelection().id).toBe(visible);
      expect(grants.list()).toMatchObject([{ kind: "review-delegation", threadId: phone }]);
    } finally {
      await host.close();
      clean();
    }
  },
);

test
  .runIf(process.platform === "win32")
  .each(["last grant revoked", "disconnected", "expired", "closed"] as const)(
  "reuses a mobile background session grant across turns and retires its connection when %s",
  async (exit) => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const foreground = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    const phone = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
    const other = "cccccccc-cccc-4ccc-accc-cccccccccccc";
    for (const id of [other, phone, foreground]) {
      store.activate(project, null);
      store.bind(project, id);
    }
    vi.mocked(readProjectThreadHistory).mockResolvedValue([]);
    const connections: Array<{
      id: string;
      lifetime: AbortController;
      close: ReturnType<typeof mockSession>["close"];
    }> = [];
    let sequence = 0;
    vi.mocked(openConversation)
      .mockReset()
      .mockImplementation(async (options) => {
        const id = options.resumeThreadId!;
        const session = mockSession(id);
        const lifetime = new AbortController();
        const sessionId = `mobile-connection-${connections.length + 1}`;
        connections.push({ id, lifetime, close: session.close });
        session.close.mockImplementation(async () => lifetime.abort());
        session.sendMessage.mockImplementation(async () => {
          lifetime.signal.throwIfAborted();
          const turnId = `mobile-turn-${++sequence}`;
          const ids = { threadId: id, turnId };
          options.onEvent({ type: "turn", ...ids });
          const result = options.computerTool!.call(
            {
              ...ids,
              name: "computer_use",
              arguments: { action: "list_windows", app: "Calculator" },
              callId: `call-${turnId}`,
              computerRecipient: { id: sessionId, sessionId, label: "Fixture model" },
              computerRecipientSignal: lifetime.signal,
            },
            lifetime.signal,
          );
          if (options.computerSelected?.()) await result;
          else await expect(result).rejects.toMatchObject({ code: "not_allowed" });
          options.onEvent({ type: "completed", ...ids });
        });
        return Object.assign(session, {
          isDisconnected: () => lifetime.signal.aborted,
          computerRecipientLifetime: () => lifetime.signal,
        });
      });
    const grants = createComputerSessionGrants();
    const events: DesktopConversationEvent[] = [];
    const host = createConcurrentWindowWorkspace(
      async () => [],
      {
        onEvent() {},
        computerWindowEnabled: () => true,
        computerSessionGrants: grants,
        computerRuntime: createComputerRuntimeStub(),
      },
      (event) => events.push(event),
      store,
    );
    function send(requestId: string, expectedThreadId = phone) {
      host.submitMessage(
        {
          workspacePath: project,
          requestId,
          expectedThreadId,
          computerUse: true,
          permissionMode: "request-approval",
          text: "@Computer 查找计算器窗口",
        },
        "mobile",
      );
    }
    function pending(requestId: string) {
      return events.find(
        (message) =>
          message.requestId === requestId && message.event.type === "commandApprovalRequested",
      )?.event;
    }
    async function approve(requestId: string, scope: "session" | "once") {
      await vi.waitFor(() => expect(pending(requestId)).toBeDefined());
      const event = pending(requestId);
      if (event?.type !== "commandApprovalRequested") throw new Error("Expected scoped approval");
      expect(event.computerApproval?.scopes).toContain(scope);
      expect(
        host.decideCommandApproval({
          workspacePath: project,
          requestId,
          threadId: event.threadId,
          turnId: event.turnId,
          itemId: event.itemId,
          approvalKey: event.approvalKey,
          decision: "accept",
          computerApproval: { version: 1, scope },
        }),
      ).toEqual({ answered: true });
    }
    async function finished(requestId: string) {
      await vi.waitFor(() =>
        expect(events).toContainEqual(
          expect.objectContaining({
            requestId,
            event: expect.objectContaining({ type: "completed" }),
          }),
        ),
      );
    }
    try {
      await host.getConversationHistory({ workspacePath: project });
      if (exit === "expired") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      send("phone-first");
      await approve("phone-first", "session");
      await finished("phone-first");
      const first = connections.find((connection) => connection.id === phone)!;
      const [grant] = grants.list();
      expect(first.close).not.toHaveBeenCalled();
      expect(grant?.threadId).toBe(phone);

      send("phone-second");
      await finished("phone-second");
      expect(pending("phone-second")).toBeUndefined();
      expect(nativeCall).toHaveBeenCalledTimes(2);
      expect(connections.filter((connection) => connection.id === phone)).toEqual([first]);
      expect(host.mobileSelection().id).toBe(foreground);
      expect(store.projectThreads(project).activeThreadId).toBe(foreground);

      send("phone-another", other);
      await approve("phone-another", exit === "closed" ? "session" : "once");
      await finished("phone-another");
      const second = connections.find((connection) => connection.id === other)!;
      await vi.waitFor(() => expect(second.close).toHaveBeenCalledOnce());
      // No grant, or a second idle session, must not displace the existing retained connection.
      expect(first.close).not.toHaveBeenCalled();
      expect(grants.list()).toEqual([grant]);

      if (exit === "last grant revoked") {
        const secondGrant = grants.remember(
          "another-capability",
          {
            capability: "read",
            workspacePath: project,
            threadId: phone,
            label: "Fixture window",
            recipientLabel: "Fixture model",
          },
          first.lifetime.signal,
        );
        expect(grants.revoke({ id: grant!.id })).toBe(true);
        expect(first.close).not.toHaveBeenCalled();
        expect(grants.revoke({ id: secondGrant })).toBe(true);
      } else if (exit === "disconnected") {
        first.lifetime.abort();
      } else if (exit === "expired") {
        const reading = gate<void>();
        const releaseRead = gate<void>();
        const fetch = vi
          .spyOn(composerResources, "fetchComposerSuggestions")
          .mockImplementationOnce(async () => {
            reading.resolve();
            await releaseRead.promise;
            return { list: { names: [], partial: false }, inputs: [] };
          });
        const read = host.listMobileResources({ workspacePath: project, kind: "skills" }, phone);
        void read.catch(() => {});
        try {
          await Promise.race([
            reading.promise,
            read.then(() => {
              throw new Error("Resource read did not block");
            }),
          ]);
          await vi.advanceTimersByTimeAsync(298_000);
          expect(first.close).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(2_000);
          // The reader owns its lane until completion, but expiry has already closed routing.
          expect(first.close).not.toHaveBeenCalled();
          expect(() => send("phone-expired-with-read")).toThrow("窗口忙碌");
          await expect(
            host.activateWorkspaceThread({ workspacePath: project, threadId: phone }),
          ).rejects.toThrow("窗口忙碌");
        } finally {
          releaseRead.resolve();
          await read;
          fetch.mockRestore();
        }
      } else {
        await host.close();
      }
      await vi.waitFor(() => expect(first.close).toHaveBeenCalledOnce());
      expect(grants.list()).toEqual([]);
      if (exit !== "closed") {
        send("phone-new-connection");
        await approve("phone-new-connection", "once");
        await finished("phone-new-connection");
        expect(connections.filter((connection) => connection.id === phone)).toHaveLength(2);
      }
    } finally {
      await host.close();
      grants.close();
      clean();
    }
  },
);

test.runIf(process.platform === "win32")(
  "a projectless Computer task binds a local chat and asks again on a new turn",
  async () => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const otherId = "01a259d6-e539-7702-b3bd-0b8478e8fed0";
    const session = engineComputerSession(id);
    const otherSession = engineComputerSession(otherId);
    vi.mocked(openConversation)
      .mockReset()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(otherSession)
      .mockResolvedValue(session);
    vi.mocked(readProjectThreadHistory).mockResolvedValue([]);
    const publish = vi.fn<(message: DesktopConversationEvent) => void>();
    const onDesktopCatalogChanged = vi.fn();
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        onDesktopCatalogChanged,
        computerWindowEnabled: () => true,
        computerRuntime: createComputerRuntimeStub(),
      },
      publish,
      store,
      join(project, "..", "local-chats"),
    );
    try {
      const local = await host.startLocalChat();
      await host.getConversationHistory({ workspacePath: local.path });
      expect(host.listSavedLocalChats()).toEqual([]);
      const input = {
        workspacePath: local.path,
        requestId: "local-computer",
        computerUse: true,
        permissionMode: "request-approval",
        expectedThreadId: null,
        text: "@computer 读取计算器结果",
      } as const;
      expect(() => host.submitMessage(input, "mobile")).toThrow();
      host.submitMessage(input);
      const getApproval = (requestId: string) =>
        publish.mock.calls
          .filter(([message]) => message.requestId === requestId)
          .map(([message]) => message.event)
          .find((event) => event.type === "commandApprovalRequested");
      await vi.waitFor(() => expect(getApproval(input.requestId)).toBeDefined());
      const { threadId, turnId, itemId, approvalKey } = getApproval(input.requestId)!;
      expect(threadId).toBe(id);
      expect(host.concurrency.state().owner).toMatchObject({ projectless: true, threadId: id });
      expect(host.concurrency.localThreadId()).toBe(id);
      expect(host.listSavedLocalChats()).toMatchObject([{ id, title: input.text }]);
      expect(openConversation).toHaveBeenCalledWith(
        expect.objectContaining({ localChat: true, computerTool: expect.anything() }),
      );
      expect(onDesktopCatalogChanged).toHaveBeenCalledWith(local.path, "localChats");
      expect(store.projectThreads(project).threads).toEqual([]);
      expect(nativeCall).not.toHaveBeenCalled();
      const answer = {
        workspacePath: local.path,
        requestId: input.requestId,
        threadId,
        turnId,
        itemId,
        approvalKey,
        decision: "accept",
        computerApproval: { version: 1, scope: "once" },
      } as const;
      expect(() => host.decideCommandApproval({ ...answer, threadId: otherId })).toThrow();
      expect(host.decideCommandApproval(answer)).toEqual({ answered: true });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(nativeCall).toHaveBeenCalledOnce();
      expect(publish.mock.lastCall?.[0].event).toMatchObject({
        type: "completed",
        threadId: id,
        turnId: "engine-turn-1",
      });

      const other = await host.startLocalChat();
      await host.getConversationHistory({ workspacePath: other.path });
      host.submitMessage({ ...input, workspacePath: other.path, requestId: "other-computer" });
      await vi.waitFor(() => expect(getApproval("other-computer")?.threadId).toBe(otherId));
      expect(nativeCall).toHaveBeenCalledOnce();
      expect(
        host.cancelComputerTask({ workspacePath: other.path, requestId: "other-computer" }),
      ).toEqual({ requested: true });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));

      const reopened = await host.startLocalChat({ threadId: id });
      expect(reopened.path).not.toBe(local.path);
      await host.getConversationHistory({ workspacePath: reopened.path });
      host.submitMessage({
        ...input,
        workspacePath: reopened.path,
        requestId: "reused-computer",
        expectedThreadId: id,
      });
      await vi.waitFor(() => expect(getApproval("reused-computer")?.threadId).toBe(id));
      expect(nativeCall).toHaveBeenCalledOnce();
      const freshApproval = getApproval("reused-computer")!;
      expect(
        host.decideCommandApproval({
          ...answer,
          workspacePath: reopened.path,
          requestId: "reused-computer",
          turnId: freshApproval.turnId,
          itemId: freshApproval.itemId,
          approvalKey: freshApproval.approvalKey,
        }),
      ).toEqual({ answered: true });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(nativeCall).toHaveBeenCalledTimes(2);
      expect(session.sendMessage).toHaveBeenCalledTimes(2);
      expect(otherSession.sendMessage).toHaveBeenCalledOnce();
    } finally {
      await host.close();
      clean();
    }
  },
);

test.runIf(process.platform === "win32").each([false, true])(
  "Full Access bypasses computer cards only with verified engine metadata (%s)",
  async (verified) => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const openConversationMock = vi.mocked(openConversation).mockReset();
    const publish = vi.fn();
    const fullAccessAvailable = vi.fn(() => true);
    const target = { pid: 42, window_id: 100 };
    const click = { action: "click", element: 0, ...target };
    const capture = { action: "capture", mode: "ax", ...target };
    const choices = [{ action: "list_apps" }, click, capture, click, capture];
    const driver = resolve("fixture/cua-driver.exe");
    const driverCalls = vi.fn((name: string, _args: Record<string, unknown>) => {
      switch (name) {
        case "start_session":
          return {};
        case "list_apps":
          return { apps: [] };
        case "list_windows":
          return { windows: [{ ...target, title: "Test app", app_name: "test.exe" }] };
        case "get_window_state":
          return {
            ...target,
            elements: [{ element_index: 0, element_token: "test:0", role: "button" }],
          };
        case "click":
          return { ok: true };
        default:
          throw new Error(`Unexpected fixture tool: ${name}`);
      }
    });
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(),
    });
    child.stdin.on("finish", () => queueMicrotask(() => child.emit("close")));
    child.stdin.on("data", (bytes: Buffer) => {
      const request = JSON.parse(bytes.toString());
      if (!request.id) return;
      const result =
        request.method === "initialize"
          ? { serverInfo: { name: "cua-driver" } }
          : { structuredContent: driverCalls(request.params.name, request.params.arguments) };
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    });
    nativeFixture.useRealBridge = true;
    nativeFixture.verifyWindow.mockImplementation(async (pid, windowId) =>
      pid === target.pid && windowId === target.window_id
        ? {
            instance: "test-window-instance",
            context: "Test app",
            label: "test.exe",
            reusable: false,
          }
        : undefined,
    );
    const { spawn: actualSpawn } =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");
    vi.mocked(spawn).mockImplementation(((command, ...args) =>
      command === driver
        ? (child as unknown as ChildProcessWithoutNullStreams)
        : Reflect.apply(actualSpawn, undefined, [command, ...args])) as typeof spawn);
    const computerRuntime = createComputerRuntimeStub();
    computerRuntime.resolveDriver.mockResolvedValue(driver);
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const session = engineComputerSession(id, choices, undefined, verified);
    openConversationMock.mockResolvedValue(session);
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        fullAccessAvailable,
        computerWindowEnabled: () => true,
        computerRuntime,
      },
      publish,
      store,
    );
    try {
      await host.getConversationHistory({ workspacePath: project });
      const send = {
        requestId: "full-access-computer",
        workspacePath: project,
        expectedThreadId: null,
        computerUse: true,
        permissionMode: "full-access",
        text: "@computer Click the test button",
      } as const;
      expect(() => host.submitMessage({ ...send, expectedThreadId: "wrong" })).toThrow(
        "会话已切换",
      );
      expect(() => host.submitMessage(send, "mobile")).toThrow();
      fullAccessAvailable.mockReturnValue(false);
      expect(() => host.submitMessage(send)).toThrow("已关闭完全访问");
      expect(driverCalls).not.toHaveBeenCalled();
      fullAccessAvailable.mockReturnValue(true);
      host.submitMessage(send);
      const approvalEvents = () =>
        publish.mock.calls
          .map(([message]) => message.event)
          .filter((event) => event.type === "commandApprovalRequested");
      const sequence = ["list_apps", "get_window_state", "click", "get_window_state"];
      const sent = () =>
        driverCalls.mock.calls
          .map(([name]) => name)
          .filter((name) => name !== "start_session" && name !== "list_windows");
      if (!verified) {
        for (const [index, capability] of ["discover-apps", "read", "submit", "read"].entries()) {
          await vi.waitFor(() => expect(approvalEvents()).toHaveLength(index + 1));
          const { threadId, turnId, itemId, approvalKey, computerApproval } =
            approvalEvents()[index]!;
          expect(computerApproval.capabilities).toEqual([capability]);
          expect(sent()).toEqual(sequence.slice(0, index));
          expect(
            host.decideCommandApproval({
              workspacePath: project,
              requestId: send.requestId,
              threadId,
              turnId,
              itemId,
              approvalKey,
              decision: "accept",
              computerApproval: {
                version: 1,
                scope: "once",
              },
            }),
          ).toEqual({ answered: true });
        }
      }
      await vi.waitFor(() =>
        expect(publish.mock.lastCall?.[0].event).toMatchObject({
          type: "completed",
          turnId: "engine-turn-1",
        }),
      );
      expect(approvalEvents()).toHaveLength(verified ? 0 : sequence.length);
      expect(sent()).toEqual(sequence);
      expect(driverCalls).toHaveBeenCalledWith(
        "click",
        expect.objectContaining({
          ...target,
          element_token: "test:0",
        }),
      );
      expect(store.computerTaskGrants.list().rows).toEqual([]);
      expect(store.projectThreads(project).activeThreadId).toBe(id);
      expect(session.sendMessage.mock.lastCall?.[0]).toBe(send.text);
    } finally {
      await host.close();
      vi.mocked(spawn).mockImplementation(actualSpawn);
      clean();
    }
  },
);

test.runIf(process.platform === "win32")(
  "a dispatched computer task can only be stopped by its originating request",
  async () => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const publish = vi.fn();
    vi.mocked(openConversation)
      .mockReset()
      .mockResolvedValue(engineComputerSession("01a259d6-e539-7702-b3bd-0b8478e8fecf"));
    nativeCall.mockImplementation(async (_args, signal) => {
      signal.throwIfAborted();
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    });
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        computerWindowEnabled: () => true,
        computerRuntime: createComputerRuntimeStub(),
      },
      publish,
      store,
    );
    const send = {
      requestId: "calculator",
      workspacePath: project,
      expectedThreadId: null,
      computerUse: true,
      permissionMode: "request-approval",
      text: "@Computer 请用计算器计算 6 × 7",
    } as const;
    try {
      await host.getConversationHistory({ workspacePath: project });
      expect(() => host.submitMessage(send, "mobile")).toThrow();
      expect(() => host.submitMessage({ ...send, text: "请用计算器计算 6 × 7" })).toThrow(
        "请从候选列表选择",
      );
      host.submitMessage(send);
      await vi.waitFor(() =>
        expect(publish.mock.lastCall?.[0].event.type).toBe("commandApprovalRequested"),
      );
      const { threadId, turnId, itemId, approvalKey } = publish.mock.lastCall![0].event;
      expect(
        host.decideCommandApproval({
          workspacePath: project,
          requestId: send.requestId,
          threadId,
          turnId,
          itemId,
          approvalKey,
          decision: "accept",
          computerApproval: { version: 1, scope: "once" },
        }),
      ).toEqual({ answered: true });
      await vi.waitFor(() => expect(nativeCall).toHaveBeenCalledOnce());
      expect(host.cancelComputerTask({ ...send, requestId: "other" })).toEqual({
        requested: false,
      });
      expect(host.cancelComputerTask({ ...send, workspacePath: project + "-wrong" })).toEqual({
        requested: false,
      });
      expect(host.cancelComputerTask(send)).toEqual({ requested: true });
      await vi.waitFor(() => expect(publish.mock.lastCall?.[0].event.type).toBe("interrupted"));
      expect(host.cancelComputerTask(send)).toEqual({ requested: false });
    } finally {
      await host.close();
      clean();
    }
  },
);

test("lists only project threads, preserves the session for invalid targets, and restores each selected history", async () => {
  const { project, other, store, host, clean } = indexedWorkspace();
  const target = { workspacePath: project };
  const activate = (threadId: string | null) =>
    host.activateWorkspaceThread({ ...target, threadId });
  const first = mockSession("one"),
    second = mockSession("two"),
    third = mockSession("three");
  const open = vi
    .mocked(openConversation)
    .mockReset()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(third);
  try {
    store.bind(other, "foreign");
    store.bind(project, first.threadId, "First");
    store.activate(project, null);
    store.bind(project, second.threadId, "Second");
    store.activate(project, first.threadId);
    const snapshot = await host.listWorkspaceThreads(target);
    expect(snapshot.activeThreadId).toBe("one");
    expect(snapshot.threads.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "one", title: "First" },
      { id: "two", title: "Second" },
    ]);
    expect(await host.getConversationHistory(target)).toEqual(first.history);
    await expect(host.listWorkspaceThreads({ workspacePath: other })).rejects.toThrow();
    await expect(
      host.activateWorkspaceThread({ workspacePath: other, threadId: "foreign" }),
    ).rejects.toThrow();
    await expect(activate("foreign")).rejects.toThrow(/unknown/i);
    await host.sendMessage("still first");
    expect(first.sendMessage).toHaveBeenCalledWith("still first");
    expect(first.close).not.toHaveBeenCalled();
    expect((await activate("two")).activeThreadId).toBe("two");
    expect(first.close).toHaveBeenCalledOnce();
    await expect(host.sendMessage("before history")).rejects.toThrow(/history/);
    expect(await host.getConversationHistory(target)).toEqual(second.history);
    await activate("one");
    expect(await host.getConversationHistory(target)).toEqual(first.history);
    expect(open.mock.calls.map(([params]) => [params.workspace, params.resumeThreadId])).toEqual([
      [project, "one"],
      [project, "two"],
      [project, "one"],
    ]);
    expect((await activate(null)).activeThreadId).toBeNull();
    await expect(host.sendMessage("before empty history")).rejects.toThrow(/history/);
    expect(await host.getConversationHistory(target)).toEqual([]);
    expect(open).toHaveBeenCalledTimes(3);
    const bind = vi.spyOn(store, "bind");
    await host.sendMessage("new thread");
    expect(bind.mock.calls).toEqual([[project, "three", "new thread"]]);
    expect(third.sendMessage).toHaveBeenCalledOnce();
    expect(await host.listWorkspaceThreads(target)).toMatchObject({
      activeThreadId: "three",
      threads: expect.arrayContaining([{ id: "three", title: "new thread" }]),
    });
    expect(store.list(other).activeThreadId).toBe("foreign");
  } finally {
    await host.close();
    clean();
  }
});

test("reads inactive catalogs without opening the engine and routes to exact, last-active and blank projects", async () => {
  const { project, other, store, pick, host, clean } = indexedWorkspace();
  const a = { workspacePath: project },
    b = { workspacePath: other };
  const open = vi
    .mocked(openConversation)
    .mockReset()
    .mockImplementation(async ({ resumeThreadId }) => {
      if (!resumeThreadId) throw new Error("unexpected thread/start");
      return mockSession(resumeThreadId);
    });
  try {
    store.bind(project, "older");
    store.activate(project, null);
    store.bind(project, "newer");
    pick.mockResolvedValueOnce([other]);
    await host.selectWorkspace();
    expect(host.listSavedProjects()).toEqual({
      projects: [
        { path: project, name: "one" },
        { path: other, name: "two" },
      ],
      registeredCount: 2,
    });
    expect(await host.getProjectThreads(a)).toEqual(store.list(project));
    expect(host.getWorkspace()?.path).toBe(other);
    expect(open).not.toHaveBeenCalled();
    await expect(host.openSavedProject({ ...a, threadId: "older" })).resolves.toEqual({
      path: project,
      name: "one",
    });
    expect(await host.getConversationHistory(a)).toEqual(mockSession("older").history);
    expect((await host.getProjectThreads(a)).activeThreadId).toBe("older");
    await host.openSavedProject(b);
    expect(await host.getConversationHistory(b)).toEqual([]);
    expect(open).toHaveBeenCalledTimes(1);
    await host.openSavedProject(a);
    expect(await host.getConversationHistory(a)).toEqual(mockSession("older").history);
    // Explicitly selecting a project is not the implicit restore route above.
    await host.openSavedProject(b);
    await host.openSavedProject({ ...a, threadId: null });
    expect(await host.getConversationHistory(a)).toEqual([]);
    expect((await host.getProjectThreads(a)).activeThreadId).toBeNull();
    expect((await host.getProjectThreads(a)).threads.map(({ id }) => id).sort()).toEqual([
      "newer",
      "older",
    ]);
    expect(open.mock.calls.map(([v]) => [v.workspace, v.resumeThreadId])).toEqual([
      [project, "older"],
      [project, "older"],
    ]);
  } finally {
    await host.close();
    clean();
  }
});

test("rejects unauthorized, inaccessible, foreign, busy and stale routes without releasing the live session", async () => {
  const { project, other, store, host, clean } = indexedWorkspace();
  const a = { workspacePath: project },
    b = { workspacePath: other };
  const live = mockSession("live"),
    stale = mockSession("stale");
  const open = vi.mocked(openConversation).mockReset().mockResolvedValueOnce(live);
  const turn = gate<void>();
  try {
    store.bind(project, "live");
    store.bind(other, "stale");
    await host.getConversationHistory(a);
    await expect(host.getProjectThreads(b)).rejects.toThrow(/unknown/i);
    await expect(host.openSavedProject(b)).rejects.toThrow(/unknown/i);
    store.select(other);
    store.select(project);
    await expect(host.openSavedProject({ ...b, threadId: "live" })).rejects.toThrow(/unknown/i);
    await expect(host.openSavedProject({ ...b, threadId: "" })).rejects.toThrow(/unknown/i);
    live.sendMessage.mockReturnValueOnce(turn.promise);
    const sending = host.sendMessage("already running");
    await expect(host.openSavedProject(b)).rejects.toThrow(/busy/i);
    turn.resolve();
    await sending;
    expect(open).toHaveBeenCalledOnce();
    open.mockRejectedValueOnce(new Error("thread/resume: stale"));
    await expect(host.openSavedProject(b)).rejects.toThrow(/stale/);
    const handshake = gate<typeof stale>();
    open.mockReturnValueOnce(handshake.promise);
    const pending = host.openSavedProject(b);
    await expect(host.selectWorkspace()).rejects.toThrow(/busy/i);
    await expect(host.sendMessage("during navigation")).rejects.toThrow(/busy/i);
    store.activate(other, null); // another host selected a blank conversation during resume
    handshake.resolve(stale);
    await expect(pending).rejects.toThrow(/changed/);
    expect(stale.close).toHaveBeenCalledOnce();
    rmSync(other, { recursive: true });
    await expect(host.openSavedProject(b)).rejects.toThrow(/inaccessible/i);
    expect(host.getWorkspace()?.path).toBe(project);
    expect(store.lastWorkspace()).toBe(project);
    await host.sendMessage("still live");
    expect(live.sendMessage).toHaveBeenCalledWith("still live");
    expect(live.close).not.toHaveBeenCalled();
  } finally {
    turn.resolve();
    await host.close();
    clean();
  }
});

test("closing during a staged resume aborts the candidate and never publishes its route", async () => {
  const { project, other, store, host, clean } = indexedWorkspace();
  const late = mockSession("late"),
    handshake = gate<typeof late>();
  const open = vi.mocked(openConversation).mockReset().mockReturnValueOnce(handshake.promise);
  try {
    store.select(other);
    store.bind(other, "late");
    store.select(project);
    const pending = host.openSavedProject({ workspacePath: other });
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    const closing = host.close();
    expect(open.mock.calls[0]![0].signal?.aborted).toBe(true);
    const rejected = expect(pending).rejects.toThrow();
    handshake.resolve(late);
    await Promise.all([closing, rejected]);
    expect(late.close).toHaveBeenCalledOnce();
    expect(store.lastWorkspace()).toBe(project);
  } finally {
    handshake.resolve(late);
    await host.close();
    clean();
  }
});

test("releases the navigation lock even when returning the target worktree lease fails", async () => {
  const { project, other, store, host: initial, clean } = indexedWorkspace();
  await initial.close();
  store.select(other);
  store.select(project);
  const release = vi.fn().mockImplementationOnce(() => {
    throw new Error("lease unavailable");
  });
  const host = createWindowWorkspace(
    async () => [],
    {
      onEvent() {},
      worktreeRecovery: {
        enter: vi.fn(),
        leave: vi.fn(),
        enroll: vi.fn(),
        holdNavigation: () => release,
      },
    },
    undefined,
    store,
  );
  try {
    await expect(host.openSavedProject({ workspacePath: other, threadId: null })).rejects.toThrow(
      "lease unavailable",
    );
    expect(host.getWorkspace()?.path).toBe(other);
    expect(store.lastWorkspace()).toBe(other);
    await expect(
      host.openSavedProject({ workspacePath: project, threadId: null }),
    ).resolves.toMatchObject({ path: project });
    expect(release).toHaveBeenCalledTimes(2);
  } finally {
    await host.close();
    clean();
  }
});

test("serializes the picker, first-send handshake, turn, hydration and thread switch", async () => {
  const { project, pick, host, clean } = indexedWorkspace();
  const target = { workspacePath: project };
  const activate = () => host.activateWorkspaceThread({ ...target, threadId: null });
  const dialog = gate<string[]>(),
    handshake = gate<ReturnType<typeof mockSession>>(),
    turn = gate<void>(),
    oldClosing = gate<void>(),
    hydration = gate<ReturnType<typeof mockSession>>(),
    closing = gate<void>();
  const first = mockSession("one"),
    resumed = mockSession("one");
  pick.mockReturnValueOnce(dialog.promise);
  first.sendMessage.mockReturnValueOnce(turn.promise);
  first.close.mockReturnValueOnce(oldClosing.promise);
  resumed.close.mockReturnValueOnce(closing.promise);
  const open = vi
    .mocked(openConversation)
    .mockReset()
    .mockReturnValueOnce(handshake.promise)
    .mockReturnValueOnce(hydration.promise);
  try {
    await host.getConversationHistory(target);
    const choosing = host.selectWorkspace();
    await expect(host.listWorkspaceThreads(target)).rejects.toThrow(/busy/);
    await expect(activate()).rejects.toThrow(/busy/);
    await expect(host.sendMessage("picker active")).rejects.toThrow(/busy/);
    expect(open).not.toHaveBeenCalled();
    dialog.resolve([]);
    await choosing;
    const sending = host.sendMessage("first");
    const assertBusy = async () => {
      await expect(host.selectWorkspace()).rejects.toThrow(/busy/);
      await expect(activate()).rejects.toThrow(/busy/);
      expect(pick).toHaveBeenCalledTimes(1);
    };
    await assertBusy();
    expect((await host.listWorkspaceThreads(target)).activeThreadId).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    handshake.resolve(first);
    await vi.waitFor(() => expect(first.sendMessage).toHaveBeenCalledOnce());
    await assertBusy();
    expect((await host.listWorkspaceThreads(target)).activeThreadId).toBe("one");
    turn.resolve();
    await sending;
    const restoring = host.getConversationHistory(target);
    await vi.waitFor(() => expect(first.close).toHaveBeenCalledOnce());
    expect(host.getConversationHistory(target)).toBe(restoring);
    await assertBusy();
    expect(open).toHaveBeenCalledTimes(1);
    oldClosing.resolve();
    expect((await host.listWorkspaceThreads(target)).activeThreadId).toBe("one");
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    await assertBusy();
    await expect(host.sendMessage("still loading")).rejects.toThrow(/busy/);
    hydration.resolve(resumed);
    await restoring;
    const switching = activate();
    await expect(host.listWorkspaceThreads(target)).rejects.toThrow(/busy/);
    await assertBusy();
    expect(resumed.close).toHaveBeenCalledOnce();
    closing.resolve();
    await switching;
    await host.close();
    await expect(host.listWorkspaceThreads(target)).rejects.toThrow();
    await expect(activate()).rejects.toThrow();
    await expect(host.selectWorkspace()).rejects.toThrow();
  } finally {
    dialog.resolve([]);
    handshake.resolve(first);
    turn.resolve();
    oldClosing.resolve();
    hydration.resolve(resumed);
    closing.resolve();
    await host.close();
    clean();
  }
});

test.each([false, true])(
  "a late handshake after window close cannot install a session (resuming: %s)",
  async (resume) => {
    const { project, store, host, clean } = indexedWorkspace();
    const target = { workspacePath: project };
    const late = mockSession("late");
    const handshake = gate<typeof late>();
    const open = vi.mocked(openConversation).mockReset().mockReturnValueOnce(handshake.promise);
    try {
      if (resume) store.bind(project, late.threadId);
      else await host.getConversationHistory(target);
      const before = store.list(project);
      const operation = resume ? host.getConversationHistory(target) : host.sendMessage("first");
      await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      const closed = host.close();
      expect(open.mock.calls[0]![0].signal?.aborted).toBe(true);
      const rejected = expect(operation).rejects.toThrow();
      handshake.resolve(late);
      await Promise.all([closed, rejected]);
      expect(late.close).toHaveBeenCalledOnce();
      expect(late.sendMessage).not.toHaveBeenCalled();
      expect(store.list(project)).toEqual(before);
    } finally {
      handshake.resolve(late);
      await host.close();
      clean();
    }
  },
);
test("preserves commas in a single selection, retains it on cancel, and replaces it on success", async () => {
  const path = join(parse(process.cwd()).root, "工作,目录", "one,two");
  const root = parse(path).root;
  const pick = vi
    .fn<() => Promise<string[]>>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([path])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([root]);
  const workspace = createWindowWorkspace(pick);
  expect(workspace.getWorkspace()).toBeNull();
  expect(await workspace.selectWorkspace()).toBeNull();
  const selected = { name: "one,two", path };
  expect(await workspace.selectWorkspace()).toEqual(selected);
  expect(await workspace.selectWorkspace()).toEqual(selected);
  expect(workspace.getWorkspace()).toEqual(selected);
  expect(createWindowWorkspace(pick).getWorkspace()).toBeNull();
  expect(await workspace.selectWorkspace()).toEqual({ name: root, path: root });
});

test("keeps the source live if the picked directory disappears while discovery drains", async () => {
  const { project, other, store, host, pick, clean } = indexedWorkspace();
  const readStopped = gate<void>();
  const drain = gate<void>();
  const live = mockSession("live");
  const fetch = vi
    .spyOn(composerResources, "fetchComposerSuggestions")
    .mockImplementationOnce(async (_kind, _cwd, _binary, signal) => {
      signal.addEventListener("abort", () => readStopped.resolve(), { once: true });
      await drain.promise;
      return { list: { names: [], partial: false }, inputs: [] };
    });
  const open = vi.mocked(openConversation).mockReset().mockResolvedValueOnce(live);
  try {
    store.bind(project, "live");
    await host.getConversationHistory({ workspacePath: project });
    const reading = host.listComposerResources({ workspacePath: project, kind: "skills" });
    const cancelled = expect(reading).rejects.toThrow();
    pick.mockResolvedValueOnce([other]);
    const choosing = host.selectWorkspace({ threadId: null });
    const unavailable = expect(choosing).rejects.toThrow(/accessible/);
    await readStopped.promise;
    expect(host.getWorkspace()?.path).toBe(project);
    expect(store.lastWorkspace()).toBe(project);
    expect(store.savedProjectSettings(other)).toBeUndefined();
    rmdirSync(other);
    drain.resolve();
    await Promise.all([cancelled, unavailable]);
    await host.sendMessage("still live");
    expect(live.sendMessage).toHaveBeenLastCalledWith("still live");
    expect(live.close).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  } finally {
    drain.resolve();
    fetch.mockRestore();
    await host.close();
    clean();
  }
});

test.each([false, true])(
  "commits the picked route despite source close failure (restoring archived project: %s)",
  async (restoring) => {
    const { project, other, store, host, pick, clean } = indexedWorkspace();
    const live = mockSession("live");
    const closing = Promise.withResolvers<void>();
    live.close.mockReturnValueOnce(closing.promise);
    vi.mocked(openConversation).mockReset().mockResolvedValueOnce(live);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      if (restoring) {
        store.select(other);
        store.bind(other, "saved");
        store.select(project);
        store.archiveProject(other);
      }
      store.bind(project, "live");
      await host.getConversationHistory({ workspacePath: project });
      pick.mockResolvedValueOnce([]).mockResolvedValueOnce([other]);
      await expect(host.selectWorkspace({ threadId: null })).resolves.toMatchObject({
        path: project,
      });
      expect(store.lastWorkspace()).toBe(project);
      expect(live.close).not.toHaveBeenCalled();
      const choosing = host.selectWorkspace({ threadId: null });
      await vi.waitFor(() => expect(live.close).toHaveBeenCalledOnce());
      expect(host.getWorkspace()?.path).toBe(other);
      expect(store.lastWorkspace()).toBe(other);
      closing.reject(new Error("source close failed"));
      await expect(choosing).resolves.toMatchObject({ path: other });
      expect(store.projectThreads(other, { forNavigation: true }).activeThreadId).toBe(
        restoring ? "saved" : null,
      );
      expect(warn).toHaveBeenCalledWith(expect.any(String), expect.any(AggregateError));
    } finally {
      closing.resolve();
      warn.mockRestore();
      await host.close();
      clean();
    }
  },
);

test("shares an open picker and can retry after a native failure", async () => {
  const pick = vi
    .fn<() => Promise<string[]>>()
    .mockResolvedValueOnce(["first"])
    .mockRejectedValueOnce(new Error("dialog failed"))
    .mockResolvedValueOnce(["next"]);
  const workspace = createWindowWorkspace(pick);
  const first = workspace.selectWorkspace();
  expect(workspace.selectWorkspace()).toBe(first);
  expect(pick).toHaveBeenCalledTimes(1);
  await first;
  await expect(workspace.selectWorkspace()).rejects.toThrow("dialog failed");
  expect(workspace.getWorkspace()?.path).toBe("first");
  expect(await workspace.selectWorkspace()).toEqual({ name: "next", path: "next" });
});

test("opens on first send, keeps the conversation after cancellation or reselection, and closes it on a switch", async () => {
  const root = parse(process.cwd()).root;
  const firstPath = join(root, "one");
  const nextPath = join(root, "two");
  const pick = vi
    .fn<() => Promise<string[]>>()
    .mockResolvedValueOnce([firstPath])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([firstPath])
    .mockResolvedValueOnce([nextPath]);
  const first = {
    threadId: "thread-1",
    history: [],
    steerTurn: vi.fn<SteerTurn>(),
    interruptTurn: vi.fn(),
    decideCommandApproval: vi.fn(),
    decideFileApproval: vi.fn(),
    answerPlanQuestion: vi.fn(),
    listMcpDirectory: vi.fn(async () => []),
    verifyComposerResources: vi.fn(),
    sendMessage: vi.fn(async (_text: string) => {}),
    revertForEdit: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const next = {
    threadId: "thread-2",
    history: [],
    steerTurn: vi.fn<SteerTurn>(),
    interruptTurn: vi.fn(),
    decideCommandApproval: vi.fn(),
    decideFileApproval: vi.fn(),
    answerPlanQuestion: vi.fn(),
    listMcpDirectory: vi.fn(async () => []),
    verifyComposerResources: vi.fn(),
    sendMessage: vi.fn(async (_text: string) => {}),
    revertForEdit: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const open = vi
    .mocked(openConversation)
    .mockReset()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next);
  const workspace = createWindowWorkspace(pick, {
    binary: join(parse(process.cwd()).root, "codex.exe"),
    onEvent: vi.fn(),
  });
  await expect(workspace.sendMessage("no workspace")).rejects.toThrow();
  await workspace.selectWorkspace();
  expect(open).not.toHaveBeenCalled();
  await workspace.sendMessage("first message");
  await workspace.selectWorkspace();
  await workspace.sendMessage("after cancel");
  await workspace.selectWorkspace();
  await workspace.sendMessage("after reselect");
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      binary: join(parse(process.cwd()).root, "codex.exe"),
      workspace: firstPath,
    }),
  );
  expect(first.sendMessage.mock.calls).toEqual([
    ["first message"],
    ["after cancel"],
    ["after reselect"],
  ]);
  expect(first.close).not.toHaveBeenCalled();
  await workspace.selectWorkspace();
  expect(first.close).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
  await workspace.sendMessage("new workspace");
  expect(open).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      binary: join(parse(process.cwd()).root, "codex.exe"),
      workspace: nextPath,
    }),
  );
  expect(next.sendMessage.mock.calls).toEqual([["new workspace"]]);
  await workspace.close();
  expect(next.close).toHaveBeenCalledTimes(1);
});

test("browser preview exposes no workspace when there is no native bridge", async () => {
  vi.stubGlobal("window", {});
  const { isDesktop } = await import("@renderer/services/platform/electrobun.ts");
  const { getWorkspace, selectWorkspace } =
    await import("@renderer/services/workspaces/workspace.ts");
  expect(isDesktop).toBe(false);
  expect(await getWorkspace()).toBeNull();
  expect(await selectWorkspace()).toBeNull();
});

test("the SDK sends only the named RPC, waits for the picker and bounds an unanswered read", async () => {
  vi.useFakeTimers();
  const preload = { receiveMessageFromHost: (_packet: unknown) => {} };
  const send = vi.fn<(message: string) => void>();
  // No socket port: exercise Electroview's real native postMessage fallback.
  vi.stubGlobal("window", {
    __electrobunWebviewId: 1,
    __electrobun: preload,
    __electrobunHostBridge: { postMessage: send },
  });
  const { isDesktop } = await import("@renderer/services/platform/electrobun.ts");
  const { getWorkspace, selectWorkspace } =
    await import("@renderer/services/workspaces/workspace.ts");
  expect(isDesktop).toBe(true);
  async function nextRequest(count: number, method: string) {
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(count));
    const packet = JSON.parse(send.mock.calls[count - 1]![0]);
    expect(packet).toMatchObject({ type: "request", method });
    return packet.id;
  }
  const read = getWorkspace();
  const readId = await nextRequest(1, "getWorkspace");
  preload.receiveMessageFromHost({ type: "response", success: true, id: readId, payload: null });
  expect(await read).toBeNull();

  const choosing = selectWorkspace();
  const pickerId = await nextRequest(2, "selectWorkspace");
  await vi.advanceTimersByTimeAsync(10_000);
  const selected = { name: "repo", path: "C:\\repo" };
  preload.receiveMessageFromHost({
    type: "response",
    success: true,
    id: pickerId,
    payload: selected,
  });
  expect(await choosing).toEqual(selected);

  const timeout = expect(getWorkspace()).rejects.toThrow("Workspace read timed out.");
  await nextRequest(3, "getWorkspace");
  await vi.advanceTimersByTimeAsync(5_000);
  await timeout;
});

test("forwards chat events before the submit acknowledgment and detaches unmounted listeners", async () => {
  const preload = { receiveMessageFromHost: (_packet: unknown) => {} };
  const postMessage = vi.fn<(message: string) => void>();
  vi.stubGlobal("window", {
    __electrobunWebviewId: 1,
    __electrobun: preload,
    __electrobunHostBridge: { postMessage },
  });
  const { subscribeConversation, submitMessage } =
    await import("@renderer/services/conversations/conversation.ts");
  const { subscribeDesktopCatalog } = await import("@renderer/services/workspaces/desktopCatalog");
  const listener = vi.fn();
  const catalogListener = vi.fn();
  const unsubscribe = subscribeConversation(listener);
  const unsubscribeCatalog = subscribeDesktopCatalog(catalogListener);
  const params = { workspacePath: "project", requestId: "first", text: "hello" };
  const receipt = submitMessage(params);
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
  const packet = JSON.parse(postMessage.mock.calls[0]![0]);
  expect(packet).toMatchObject({ type: "request", method: "submitMessage", params });
  const payload = {
    workspacePath: params.workspacePath,
    requestId: params.requestId,
    event: { type: "thread", threadId: "t" },
  };
  const notice = { type: "message", id: "conversationEvent", payload };
  preload.receiveMessageFromHost(notice);
  expect(listener).toHaveBeenCalledWith(payload);
  const catalogNotice = {
    type: "message",
    id: "desktopCatalogChanged",
    payload: { workspacePath: "another-project" },
  };
  preload.receiveMessageFromHost(catalogNotice);
  expect(catalogListener).toHaveBeenCalledExactlyOnceWith(catalogNotice.payload);
  preload.receiveMessageFromHost({
    type: "response",
    id: packet.id,
    success: true,
    payload: { requestId: "first" },
  });
  await expect(receipt).resolves.toEqual({ requestId: "first" });
  unsubscribe();
  unsubscribeCatalog();
  preload.receiveMessageFromHost(notice);
  preload.receiveMessageFromHost(catalogNotice);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(catalogListener).toHaveBeenCalledTimes(1);
});
test("catalog changes reach every open workbench window and detach on close", async () => {
  const userData = mkdtempSync(join(tmpdir(), "codexbun-catalog-rpc-"));
  const views: {
    changed: ReturnType<typeof vi.fn>;
    review: ReturnType<typeof vi.fn>;
    close?: (event: object) => void;
  }[] = [];
  const reviews: ((
    event: import("@host/workspace/reviews/detachedReviews.ts").DetachedReviewEvent,
  ) => void)[] = [];
  const serviceChanges: ((path: string) => void)[] = [];
  const mobileChanges: ((path: string) => void)[] = [];
  vi.doMock("@host/workspace/lanes/concurrentWindowWorkspace.ts", async (actual) => {
    const module =
      await actual<typeof import("@host/workspace/lanes/concurrentWindowWorkspace.ts")>();
    return {
      createConcurrentWindowWorkspace(
        ...args: Parameters<typeof module.createConcurrentWindowWorkspace>
      ) {
        serviceChanges.push(args[1]!.onDesktopCatalogChanged!);
        reviews.push(args[1]!.onDetachedReviewEvent!);
        return module.createConcurrentWindowWorkspace(...args);
      },
    };
  });
  vi.doMock("@host/codex/runtime/composerModels.ts", () => ({
    fetchComposerModels: vi.fn(async () => ({ models: [] })),
  }));
  vi.doMock("@host/app/mobile/chatBridge.ts", () => ({
    chatBridge: (
      ...args: Parameters<typeof import("@host/app/mobile/chatBridge.ts").chatBridge>
    ) => {
      mobileChanges.push(args[7]!);
    },
  }));
  vi.doMock("electrobun/main", () => ({
    BuildConfig: { getSync: () => ({ channel: "dev" }) },
    Tray: class {
      visible = false;
      remove = vi.fn();
    },
    BrowserView: {
      defineRPC: () => ({ send: { desktopCatalogChanged: vi.fn(), conversationEvent: vi.fn() } }),
    },
    BrowserWindow: class {
      webview = { setNavigationRules: vi.fn() };
      private view: (typeof views)[number];
      constructor({
        rpc,
      }: {
        rpc: {
          send: {
            desktopCatalogChanged: ReturnType<typeof vi.fn>;
            conversationEvent: ReturnType<typeof vi.fn>;
          };
        };
      }) {
        this.view = { changed: rpc.send.desktopCatalogChanged, review: rpc.send.conversationEvent };
        views.push(this.view);
      }
      on(event: string, handler: (event: object) => void) {
        if (event === "close") this.view.close = handler;
      }
    },
    Screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }),
    },
    Utils: { paths: { userData } },
  }));
  try {
    const { openWorkspaceWindow } = await import("@host/index.ts");
    await openWorkspaceWindow();
    expect(views).toHaveLength(2);
    const [first, second] = views;
    const workspacePath = join(userData, "another-project");
    mobileChanges[1]!(workspacePath);
    expect(first!.changed).toHaveBeenCalledExactlyOnceWith({ workspacePath });
    expect(second!.changed).toHaveBeenCalledExactlyOnceWith({ workspacePath });
    const event: import("@host/workspace/reviews/detachedReviews.ts").DetachedReviewEvent = {
      workspacePath,
      requestId: "r",
      event: { type: "turn", threadId: "review", turnId: "t" },
      detachedReview: {
        threadId: "review",
        turnId: "t",
        prompt: "check",
        status: "unknown",
        events: [],
        liveReviewRequestId: "r",
      },
    };
    reviews[0]!(event);
    expect(first!.review).toHaveBeenCalledExactlyOnceWith(event);
    expect(second!.review).toHaveBeenCalledExactlyOnceWith(event);
    second!.close!({});
    reviews[0]!(event);
    expect(first!.review).toHaveBeenCalledTimes(2);
    expect(second!.review).toHaveBeenCalledTimes(1);
    serviceChanges[0]!(workspacePath);
    expect(first!.changed).toHaveBeenCalledTimes(2);
    expect(second!.changed).toHaveBeenCalledTimes(1);
  } finally {
    for (const view of views) view.close?.({});
    vi.doUnmock("electrobun/main");
    vi.doUnmock("@host/app/mobile/chatBridge.ts");
    vi.doUnmock("@host/workspace/lanes/concurrentWindowWorkspace.ts");
    vi.doUnmock("@host/codex/runtime/composerModels.ts");
    rmSync(userData, { recursive: true, force: true });
  }
});

test.each([true, false])(
  "preserves workspace history through the native window lifecycle with tray availability %s",
  async (trayAvailable) => {
    const setNavigationRules = vi.fn();
    const userData = mkdtempSync(join(tmpdir(), "codexbun-native-rpc-"));
    const projectPath = join(userData, "project");
    mkdirSync(projectPath);
    const openFileDialog = vi.fn(async () => [projectPath]);
    const openExternal = vi.fn(() => true);
    const createWindow = vi.fn();
    const on = vi.fn<(name: string, handler: (event: object) => void) => void>();
    const closeWindow = vi.fn();
    const hide = vi.fn();
    const activate = vi.fn();
    const quit = vi.fn();
    const trayMenu = vi.fn();
    vi.doMock("@host/platform/windows/trayPopup.ts", () => ({ showTrayPopup: trayMenu }));
    const trayEvents = vi.fn<(name: string, handler: (event: object) => Promise<void>) => void>();
    const petShow = vi.fn();
    const petHide = vi.fn();
    const bridgeStop = vi.fn();
    const mobileClose = vi.fn();
    const serviceStopped = gate<"confirmed">();
    const stopService = vi.fn(() => serviceStopped.promise);
    vi.doMock("@host/app/mobile/chatBridge.ts", () => ({
      chatBridge: () => ({ observe: vi.fn(), close: mobileClose }),
    }));
    vi.doMock("@host/app/mobile/listenChatBridge.ts", () => ({
      listenChatBridge: () => ({ stop: bridgeStop }),
    }));
    vi.doMock("@host/app/mobile/managedService.ts", () => ({
      mobileServiceEnvironment: (key: string) => ({ CODEXBUN_MOBILE_BRIDGE_KEY: key }),
      startManagedMobileService: () => ({ status: vi.fn(), close: stopService }),
    }));
    let petClick: (() => void) | undefined;
    vi.doMock("@host/app/pets/window.ts", () => ({
      createPetWindow(options: { onActivate: () => void }) {
        petClick = options.onActivate;
        return { show: petShow, hide: petHide, cards: vi.fn(), activity: vi.fn(), close: vi.fn() };
      },
    }));
    const closeConversation = vi.fn(async () => {});
    const modelCatalog = { models: [], configured: { model: "startup-model" } };
    const fetchComposerModels = vi.fn<
      typeof import("@host/codex/runtime/composerModels.ts").fetchComposerModels
    >(async () => modelCatalog);
    vi.doMock("@host/codex/runtime/composerModels.ts", () => ({ fetchComposerModels }));
    const completed = { type: "completed", threadId: "window-thread", turnId: "turn-1" } as const;
    vi.mocked(openConversation)
      .mockReset()
      .mockImplementation(async ({ onEvent }) => ({
        threadId: "window-thread",
        history: [],
        steerTurn: vi.fn<SteerTurn>(),
        interruptTurn: vi.fn(),
        decideCommandApproval: vi.fn(),
        decideFileApproval: vi.fn(),
        answerPlanQuestion: vi.fn(),
        listMcpDirectory: vi.fn(async () => []),
        verifyComposerResources: vi.fn(),
        sendMessage: vi.fn(async () => {
          onEvent(completed);
        }),
        revertForEdit: vi.fn(async () => {}),
        close: closeConversation,
      }));
    vi.doMock("electrobun/main", () => ({
      BuildConfig: { getSync: () => ({ channel: "dev" }) },
      Tray: class {
        visible = trayAvailable;
        on = trayEvents;
        remove = vi.fn();
      },
      BrowserView: {
        defineRPC: (config: { handlers: { requests: unknown } }) => ({
          requests: config.handlers.requests,
          send: { conversationEvent: vi.fn(), desktopPetChanged: vi.fn() },
        }),
      },
      BrowserWindow: class {
        on = on;
        close = closeWindow;
        hide = hide;
        show = vi.fn();
        activate = activate;
        isMinimized = () => false;
        webview = { setNavigationRules };
        constructor(options: unknown) {
          createWindow(options);
        }
      },
      Screen: {
        getPrimaryDisplay: () => ({ workArea: { x: 100, y: 25, width: 1600, height: 1000 } }),
      },
      Utils: { quit, openFileDialog, openExternal, paths: { userData } },
    }));
    try {
      const { openWorkspaceWindow } = await import("@host/index.ts");
      expect(createWindow).toHaveBeenCalledTimes(1);
      createWindow.mock.calls[0]![0].rpc.requests.rendererReady({ attempt: 0 });
      createWindow.mockClear();
      on.mockClear();
      const window = await openWorkspaceWindow({
        binary: join(parse(process.cwd()).root, "codex.exe"),
        onEvent: vi.fn(),
      });
      expect(createWindow).toHaveBeenCalledTimes(1);
      const [options] = createWindow.mock.calls[0]!;
      options.rpc.requests.rendererReady({ attempt: 0 });
      expect(options).toMatchObject({
        frame:
          process.platform === "win32"
            ? { x: 100, y: 85, width: 1600, height: 880 }
            : { x: 48, y: 32, width: 1200, height: 800 },
        title: "CodexBun",
        renderer: "native",
        url: "views://mainview/index.html",
      });
      expect(setNavigationRules).toHaveBeenCalledWith(["^*", options.url]);
      expect(openExternal).not.toHaveBeenCalled();
      expect(() =>
        options.rpc.requests.openExternalHttpsLink({ url: "http://example.invalid/" }),
      ).toThrow("Only HTTPS");
      expect(() =>
        options.rpc.requests.openExternalHttpsLink({ url: "https://user:secret@example.invalid/" }),
      ).toThrow("Only HTTPS");
      expect(openExternal).not.toHaveBeenCalled();
      options.rpc.requests.openExternalHttpsLink({ url: "HTTPS://EXAMPLE.INVALID:8443/path#part" });
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(
        "https://example.invalid:8443/path#part",
      );
      expect(options.rpc.requests.interruptTurn).toBeTypeOf("function");
      expect(options.rpc.requests.decideFileApproval).toBeTypeOf("function");
      expect(options.rpc.requests.getWorkspace()).toBeNull();
      expect(fetchComposerModels.mock.lastCall).toEqual([
        homedir(),
        join(parse(process.cwd()).root, "codex.exe"),
        expect.any(AbortSignal),
        true,
      ]);
      await expect(options.rpc.requests.listComposerModels({ startup: true })).resolves.toEqual(
        modelCatalog,
      );
      const permissionScope = { workspacePath: projectPath };
      expect(() => options.rpc.requests.getMainChatPermissionModes(permissionScope)).toThrow();
      await options.rpc.requests.selectWorkspace();
      expect(options.rpc.requests.getMainChatPermissionModes(permissionScope)).toEqual([
        "read-only",
        "request-approval",
        "auto-review",
        "full-access",
      ]);
      expect(openConversation).not.toHaveBeenCalled();
      expect(openFileDialog).toHaveBeenCalledWith({
        canChooseDirectory: true,
        canChooseFiles: false,
        allowsMultipleSelection: false,
      });
      await expect(
        options.rpc.requests.getConversationHistory({ workspacePath: projectPath }),
      ).resolves.toEqual([]);
      const firstLine = "中文🧪".repeat(16);
      const request = {
        requestId: "native-request",
        workspacePath: projectPath,
        text: `\n  ${firstLine}超出的文字\n后续正文`,
      };
      expect(await options.rpc.requests.submitMessage(request)).toStrictEqual({
        requestId: request.requestId,
      });
      await vi.waitFor(() =>
        expect(options.rpc.send.conversationEvent.mock.calls).toStrictEqual([
          [
            {
              ...permissionScope,
              requestId: request.requestId,
              event: { type: "thread", threadId: completed.threadId },
            },
          ],
          [{ ...permissionScope, requestId: request.requestId, event: completed }],
        ]),
      );
      await window.sendMessage("follow-up");
      const index = join(userData, "threads");
      const expectedSnapshot = {
        activeThreadId: "window-thread",
        threads: [{ id: "window-thread", title: firstLine }],
      };
      const snapshotRequest = options.rpc.requests.getWorkspaceThreadSnapshot;
      await expect(snapshotRequest(permissionScope)).resolves.toBeNull();
      await expect(snapshotRequest({ workspacePath: userData })).rejects.toThrow();
      vi.mocked(fetchProjectThreads)
        .mockResolvedValueOnce([
          { id: "window-thread", title: "Account title", updatedAt: 123 },
          { id: "unbound", title: "Private discovery" },
        ])
        .mockRejectedValueOnce(new Error("engine unavailable"));
      await expect(
        options.rpc.requests.listWorkspaceThreads(permissionScope),
      ).resolves.toMatchObject({
        threads: [{ title: "Account title" }, { title: "Private discovery" }],
      });
      await expect(options.rpc.requests.listWorkspaceThreads(permissionScope)).resolves.toEqual(
        expectedSnapshot,
      );
      const closeRequest: { response?: { allow: boolean } } = {};
      const useTray = process.platform === "win32" && trayAvailable;
      if (useTray) {
        await expect(options.rpc.requests.toggleDesktopPet()).resolves.toMatchObject({
          enabled: true,
        });
        expect(petShow).toHaveBeenCalledOnce();
      }
      for (const [event, handler] of on.mock.calls) {
        if (event === "will-close") handler(closeRequest);
      }
      expect(closeRequest.response?.allow).toBe(false);
      if (useTray) {
        expect(hide).toHaveBeenCalledOnce();
        expect(bridgeStop).not.toHaveBeenCalled();
        expect(mobileClose).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(petShow).toHaveBeenCalledOnce());
        expect(closeConversation).not.toHaveBeenCalled();
        await window.sendMessage("still running in the background");
        petClick!();
        expect(activate).toHaveBeenCalledOnce();
        await expect(options.rpc.requests.getDesktopPetSettings()).resolves.toMatchObject({
          enabled: true,
        });
        expect(petHide).not.toHaveBeenCalled();
        await options.rpc.requests.toggleDesktopPet();
        expect(petHide).toHaveBeenCalledOnce();
        const trayClick = trayEvents.mock.lastCall![1];
        const requestClose = on.mock.calls.find(([name]) => name === "will-close")![1];
        requestClose({});
        await expect(options.rpc.requests.getDesktopPetSettings()).resolves.toMatchObject({
          enabled: false,
        });
        expect(petShow).toHaveBeenCalledOnce();
        trayMenu.mockResolvedValueOnce(undefined);
        await trayClick({ data: { action: "" } });
        expect(activate).toHaveBeenCalledOnce();
        expect(trayMenu.mock.lastCall?.[0]).toMatchObject([
          { action: "new-chat" },
          { action: "open" },
          { type: "separator" },
          { action: "quit" },
        ]);
        trayMenu.mockResolvedValueOnce("open");
        await trayClick({ data: { action: "" } });
        expect(activate).toHaveBeenCalledTimes(2);
        trayMenu.mockResolvedValueOnce("quit");
        const pendingQuit = trayClick({ data: { action: "" } });
        await trayClick({ data: { action: "" } });
        await pendingQuit;
        await trayClick({ data: { action: "" } });
        expect(trayMenu).toHaveBeenCalledTimes(3);
      }
      expect(closeWindow).not.toHaveBeenCalled();
      expect(createThreadStore(index).readSidebarSnapshot(projectPath)).toEqual(expectedSnapshot);
      await vi.waitFor(() => expect(stopService).toHaveBeenCalledOnce());
      expect(useTray ? quit : closeWindow).not.toHaveBeenCalled();
      const willClose = on.mock.calls.find(([name]) => name === "will-close")![1];
      const draining: { response?: { allow: boolean } } = {};
      willClose(draining);
      expect(draining.response?.allow).toBe(false);
      serviceStopped.resolve("confirmed");
      await vi.waitFor(() => expect(useTray ? quit : closeWindow).toHaveBeenCalledTimes(1));
      const drained: { response?: { allow: boolean } } = {};
      willClose(drained);
      expect(drained.response?.allow).not.toBe(false);
      for (const [event, handler] of on.mock.calls) {
        if (event === "close") handler({});
      }
      await vi.waitFor(() => expect(closeConversation).toHaveBeenCalledTimes(1));
      expect(bridgeStop).toHaveBeenCalledExactlyOnceWith(true);
      expect(mobileClose).toHaveBeenCalledOnce();
      createWindow.mockClear();
      await openWorkspaceWindow();
      const [restarted] = createWindow.mock.calls[0]!;
      restarted.rpc.requests.rendererReady({ attempt: 0 });
      expect(fetchComposerModels.mock.lastCall?.[0]).toBe(projectPath);
      await expect(
        restarted.rpc.requests.listComposerModels({ startup: true, workspacePath: projectPath }),
      ).resolves.toEqual(modelCatalog);
      const calls = vi.mocked(fetchProjectThreads).mock.calls.length;
      await expect(
        restarted.rpc.requests.getWorkspaceThreadSnapshot(permissionScope),
      ).resolves.toEqual(expectedSnapshot);
      expect(fetchProjectThreads).toHaveBeenCalledTimes(calls);
    } finally {
      serviceStopped.resolve("confirmed");
      vi.doUnmock("@host/platform/windows/trayPopup.ts");
      vi.doUnmock("electrobun/main");
      vi.doUnmock("@host/app/pets/window.ts");
      vi.doUnmock("@host/app/mobile/chatBridge.ts");
      vi.doUnmock("@host/app/mobile/listenChatBridge.ts");
      vi.doUnmock("@host/app/mobile/managedService.ts");
      vi.doUnmock("@host/codex/runtime/composerModels.ts");
      rmSync(userData, { recursive: true, force: true });
    }
  },
);

test.each(["main", "side"])(
  "%s can start first; overlapping turns keep independent controls and catalog ownership",
  async (first) => {
    const { project, host, store, clean } = indexedWorkspace();
    const scope = { workspacePath: project };
    const main = mockSession("main"),
      side = mockSession("side");
    const mainDone = gate<void>(),
      sideDone = gate<void>();
    main.sendMessage.mockReturnValueOnce(mainDone.promise);
    side.sendMessage.mockReturnValueOnce(sideDone.promise);
    const open = vi
      .mocked(openConversation)
      .mockReset()
      .mockImplementation(async (options) => (options.enableFileApprovals === false ? side : main));
    try {
      await host.getConversationHistory(scope);
      const startMain = () =>
        host.submitMessage({
          ...scope,
          requestId: "main-request",
          expectedThreadId: null,
          text: "main question",
        });
      const startSide = () => host.sendSideChat({ ...scope, text: "side question" });
      if (first === "main") startMain();
      const sideResult = startSide();
      const settledSide = sideResult.then(
        (result) => result.text,
        (e: Error) => e.message,
      );
      if (first === "side") startMain();
      await vi.waitFor(() => {
        expect(main.sendMessage).toHaveBeenCalledOnce();
        expect(side.sendMessage).toHaveBeenCalledOnce();
      });
      const mainEvent = open.mock.calls.find(([o]) => o.enableFileApprovals !== false)![0].onEvent;
      const sideEvent = open.mock.calls.find(([o]) => o.enableFileApprovals === false)![0].onEvent;
      const turn = { threadId: "main", turnId: "turn" };
      mainEvent({ ...turn, type: "turn" });
      sideEvent({
        threadId: "side",
        turnId: "turn",
        type: "delta",
        itemId: "a",
        text: "side only",
      });
      await expect(host.sendMessage("duplicate main")).rejects.toThrow();
      await expect(startSide()).rejects.toThrow(/侧聊正忙/);
      if (first === "main") {
        await host.resetSideChat(scope);
        expect(main.close).not.toHaveBeenCalled();
        expect(main.interruptTurn).not.toHaveBeenCalled();
        expect(host.concurrency.state().owner?.requestId).toBe("main-request");
        sideDone.resolve();
        expect(await settledSide).toMatch(/重置/);
      } else {
        await host.interruptTurn({ ...scope, requestId: "main-request", ...turn });
        expect(main.interruptTurn).toHaveBeenCalledWith(turn);
        mainEvent({ ...turn, type: "interrupted" });
        mainDone.resolve();
        await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
        expect(side.interruptTurn).not.toHaveBeenCalled();
        expect(side.close).not.toHaveBeenCalled();
        sideDone.resolve();
        expect(await settledSide).toBe("side only");
      }
      expect(store.projectThreads(project).threads.map((t) => t.id)).toEqual(["main"]);
    } finally {
      mainDone.resolve();
      sideDone.resolve();
      await host.close();
      clean();
    }
  },
);

test("reselecting the current folder from a hydrated blank composer does not invalidate its first send", async () => {
  const { host, project, pick, clean } = indexedWorkspace();
  const session = mockSession("fresh");
  const open = vi.mocked(openConversation).mockReset().mockResolvedValue(session);
  try {
    await host.getConversationHistory({ workspacePath: project });
    pick.mockResolvedValue([project]);
    await host.selectWorkspace({ threadId: null });
    expect(open).not.toHaveBeenCalled();
    await host.sendMessage("first");
    expect(session.sendMessage).toHaveBeenCalledWith("first");
  } finally {
    await host.close();
    clean();
  }
});

test("discovers external history without binding it, and verifies the route before saving selection", async () => {
  const { project, other, store, host, clean } = indexedWorkspace();
  const a = { workspacePath: project },
    b = { workspacePath: other };
  const id = "0198eb48-8953-7f24-9acc-65f465411515";
  const row = { id, title: "Desktop chat" };
  const live = mockSession("live"),
    external = mockSession(id);
  const open = vi.mocked(openConversation).mockReset().mockResolvedValueOnce(live);
  const discover = vi
    .mocked(fetchProjectThreads)
    .mockImplementation(async (path, _binary, _signal, requested) =>
      path === other && (!requested || requested === id) ? [row] : [],
    );
  const read = vi.mocked(readProjectThreadHistory).mockImplementation(async (path) => {
    if (path !== other) throw new Error("Unknown project thread");
    return external.history;
  });
  let restarted: ReturnType<typeof createWindowWorkspace> | undefined;
  try {
    store.bind(project, "live");
    store.select(other);
    store.select(project);
    await host.getConversationHistory(a);
    await expect(host.getProjectThreads(b)).resolves.toEqual({
      activeThreadId: null,
      threads: [row],
    });
    expect(store.list(other)).toEqual({ activeThreadId: null, threads: [] });
    expect(open).toHaveBeenCalledTimes(1);
    await expect(host.activateWorkspaceThread({ ...a, threadId: id })).rejects.toThrow(/unknown/i);
    read.mockRejectedValueOnce(new Error("read failed"));
    await expect(host.openSavedProject({ ...b, threadId: id })).rejects.toThrow("read failed");
    expect(store.lastWorkspace()).toBe(project);
    expect(store.list(other).activeThreadId).toBeNull();
    expect(live.close).not.toHaveBeenCalled();
    await host.openSavedProject({ ...b, threadId: id });
    expect(host.getSelectedRouteCatalog(other)?.activeThreadId).toBe(id);
    const readsBeforeReceipt = read.mock.calls.length;
    expect(await host.getStagedRouteSnapshot(other)).toMatchObject({
      threadId: id,
      turns: external.history,
    });
    expect(await host.getStagedRouteSnapshot(other)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(readsBeforeReceipt);
    expect(store.list(other)).toEqual({ activeThreadId: id, threads: [] });
    await host.close();
    restarted = createWindowWorkspace(async () => [], { onEvent() {} }, undefined, store);
    await expect(restarted.getConversationHistory(b)).resolves.toEqual(external.history);
    expect(read.mock.lastCall?.slice(0, 5)).toEqual([
      other,
      undefined,
      expect.any(AbortSignal),
      id,
      false,
    ]);
    expect(open).toHaveBeenCalledTimes(1);
    open.mockResolvedValueOnce(external);
    await restarted.sendMessage("continue desktop chat");
    expect(discover).toHaveBeenLastCalledWith(other, undefined, expect.any(AbortSignal), id);
    expect(open).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspace: other, resumeThreadId: id, mode: "read-only" }),
    );
    expect(external.sendMessage).toHaveBeenCalledExactlyOnceWith("continue desktop chat");
    store.linkCodexProject(
      other,
      "Other",
      [],
      { projectId: "fixture", shareThreads: false },
      false,
    );
    await expect(restarted.getConversationHistory(b)).rejects.toThrow("关闭共享会话列表");
    await expect(restarted.openSavedProject({ ...b, threadId: id })).rejects.toThrow(
      "关闭共享会话列表",
    );
    await restarted.activateWorkspaceThread({ ...b, threadId: null });
    expect(store.list(other)).toEqual({ activeThreadId: null, threads: [] });
  } finally {
    await restarted?.close();
    await host.close();
    clean();
  }
});

test.runIf(process.platform === "win32")(
  "the computer switch alone cannot start a task without the current tool runtime",
  async () => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const publish = vi.fn();
    const open = vi.mocked(openConversation).mockClear();
    const host = createWindowWorkspace(
      async () => [],
      { onEvent: vi.fn(), computerWindowEnabled: () => true },
      publish,
      store,
    );
    try {
      await host.getConversationHistory({ workspacePath: project });
      expect(() =>
        host.submitMessage({
          workspacePath: project,
          requestId: "computer-without-runtime",
          text: "@Computer 请帮我填姓名",
          expectedThreadId: null,
          permissionMode: "request-approval",
          computerUse: true,
        }),
      ).toThrow("@Computer 需要在已启用电脑操控的 Windows 主机上使用");
      expect(host.concurrency.state().busy).toBe(false);
      expect(open).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    } finally {
      await host.close();
      clean();
    }
  },
);

const computerChatPolicies = [
  "auto-review",
  "request-approval",
  "full-access",
  "read-only",
] as const;

test.runIf(process.platform === "win32").each(computerChatPolicies)(
  "%s: selection enables a tool, not a standalone run; plain @Computer cannot call it",
  async (permissionMode) => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const session = mockSession(id);
    const computerRuntime = createComputerRuntimeStub();
    const denied = vi.fn();
    const selections: boolean[] = [];
    vi.mocked(openConversation).mockReset().mockResolvedValue(session);
    let seq = 0;
    session.sendMessage.mockImplementation(async () => {
      const options = vi.mocked(openConversation).mock.calls.at(-1)![0];
      const ids = { threadId: id, turnId: `real-turn-${++seq}` };
      options.onEvent({ type: "turn", ...ids });
      selections.push(options.computerSelected?.() === true);
      if (seq === 2)
        await options
          .computerTool!.call(
            {
              ...ids,
              name: "computer_use",
              callId: "call",
              arguments: { action: "capture", mode: "ax" },
            },
            new AbortController().signal,
          )
          .catch(denied);
      options.onEvent({ type: "completed", ...ids });
    });
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        computerWindowEnabled: () => true,
        computerRuntime,
        fullAccessAvailable: () => true,
      },
      vi.fn(),
      store,
    );
    const input = {
      workspacePath: project,
      text: "@Computer 只解释上一步，不要操作",
      permissionMode,
    } as const;
    try {
      await host.getConversationHistory({ workspacePath: project });
      host.submitMessage({
        ...input,
        requestId: "selected",
        expectedThreadId: null,
        computerUse: true,
      });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));

      host.submitMessage({ ...input, requestId: "plain", expectedThreadId: id });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(session.sendMessage).toHaveBeenCalledTimes(2);
      expect(denied).toHaveBeenCalledWith(expect.objectContaining({ code: "not_allowed" }));

      host.submitMessage({
        ...input,
        requestId: "selected-again",
        expectedThreadId: id,
        computerUse: true,
      });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));

      expect(selections).toEqual([true, false, true]);
      expect(openConversation).toHaveBeenCalledOnce();
      expect(computerRuntime.exclusive).not.toHaveBeenCalled();
    } finally {
      await host.close();
      clean();
    }
  },
);

test.runIf(process.platform === "win32")(
  "an ordinary first side turn registers tools and only a selected follow-up can call them",
  async () => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const runtime = createComputerRuntimeStub();
    let enabled = false;
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        computerWindowEnabled: () => enabled,
        computerRuntime: runtime,
      },
      vi.fn(),
      store,
    );
    const session = mockSession(id);
    const names = ["computer_use", "browser_exec"];
    const recorded = new Set<string>();
    const invoke = {
      name: "computer_use",
      threadId: id,
      callId: "first-call",
      arguments: { action: "wait", seconds: 0 },
    };
    const open = vi
      .mocked(openConversation)
      .mockReset()
      .mockImplementation(async (options) => {
        // The engine only saves dynamic tools at thread/start. Resuming cannot add one.
        if (!options.resumeThreadId)
          for (const tool of options.computerTool?.specs ?? []) recorded.add(tool.name);
        return session;
      });
    let sequence = 0;
    session.sendMessage.mockImplementation(async () => {
      const options = open.mock.lastCall![0];
      const ids = { threadId: id, turnId: `side-turn-${++sequence}` };
      options.onEvent({ type: "turn", ...ids });
      if (sequence === 1) {
        expect([...recorded]).toEqual(names);
        expect(options.computerSelected?.()).toBe(false);
        // The workspace guard must also refuse an unsolicited call after settings are enabled.
        enabled = true;
        await expect(
          options.computerTool!.call({ ...invoke, ...ids }, new AbortController().signal),
        ).rejects.toMatchObject({ code: "not_allowed" });
      } else {
        expect(open).toHaveBeenCalledOnce();
        expect(options.computerSelected?.()).toBe(true);
        expect(recorded.has(invoke.name)).toBe(true);
        const signal = new AbortController().signal;
        await expect(
          options.computerTool!.call({ ...invoke, ...ids, turnId: "side-turn-1" }, signal),
        ).rejects.toMatchObject({ code: "not_allowed" });
        await expect(
          options.computerTool!.call({ ...invoke, ...ids }, signal),
        ).resolves.toBeInstanceOf(ComputerObservation);
      }
      options.onEvent({ type: "completed", ...ids });
    });
    const input = { workspacePath: project, conversationId: "tab" };
    try {
      expect(
        await host.sendSideChat({
          ...input,
          expectedThreadId: null,
          requestId: "side-first-plain",
          text: "普通消息",
        }),
      ).toMatchObject({ threadId: id });
      expect(runtime.exclusive).not.toHaveBeenCalled();
      expect(
        await host.sendSideChat({
          ...input,
          expectedThreadId: id,
          requestId: "side-second-computer",
          text: "请 @Computer 稍等",
          computerUse: true,
        }),
      ).toMatchObject({ threadId: id });
      expect(runtime.exclusive).toHaveBeenCalledOnce();
    } finally {
      await host.close();
      clean();
    }
  },
);

test.runIf(process.platform === "win32").each(computerChatPolicies)(
  "%s: side and mobile Computer requests use their own turn and recheck the enable switch",
  async (permissionMode) => {
    const { project, store, host: initial, clean } = indexedWorkspace();
    await initial.close();
    const id = "01a259d6-e539-7702-b3bd-0b8478e8fecf";
    const computerRuntime = createComputerRuntimeStub();
    let enabled = true;
    const host = createWindowWorkspace(
      async () => [],
      {
        onEvent: vi.fn(),
        computerWindowEnabled: () => enabled,
        computerRuntime,
        fullAccessAvailable: () => true,
      },
      vi.fn(),
      store,
    );
    const input = {
      workspacePath: project,
      text: "请 @Computer 查看",
      computerUse: true,
      permissionMode,
      expectedThreadId: null,
    } as const;
    vi.mocked(openConversation)
      .mockReset()
      .mockResolvedValue(engineComputerSession(id, [{ action: "wait", seconds: 0 }]));
    try {
      await host.getConversationHistory({ workspacePath: project });
      await host.sendSideChat({ ...input, conversationId: "tab", requestId: "side-computer" });
      expect(computerRuntime.exclusive).toHaveBeenCalledOnce();
      await host.sendSideChat({
        ...input,
        computerUse: undefined,
        conversationId: "tab",
        expectedThreadId: id,
        requestId: "side-plain",
      });
      expect(openConversation).toHaveBeenCalledOnce();
      expect(vi.mocked(openConversation).mock.calls.at(-1)![0].computerTool).toBeDefined();
      expect(computerRuntime.exclusive).toHaveBeenCalledOnce();
      await host.sendSideChat({
        ...input,
        conversationId: "tab",
        expectedThreadId: id,
        requestId: "side-reselected",
      });
      expect(openConversation).toHaveBeenCalledOnce();
      expect(computerRuntime.exclusive).toHaveBeenCalledTimes(2);
      host.submitMessage({ ...input, requestId: "desktop-computer" });
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(computerRuntime.exclusive).toHaveBeenCalledTimes(3);
      host.submitMessage({ ...input, requestId: "phone-computer", expectedThreadId: id }, "mobile");
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
      expect(computerRuntime.exclusive).toHaveBeenCalledTimes(4);
      enabled = false;
      expect(() =>
        host.submitMessage(
          { ...input, requestId: "phone-disabled", expectedThreadId: id },
          "mobile",
        ),
      ).toThrow();
    } finally {
      await host.close();
      clean();
    }
  },
);
