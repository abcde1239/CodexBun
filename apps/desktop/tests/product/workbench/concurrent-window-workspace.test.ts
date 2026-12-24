import { allocateScratch } from "@host/workspace/localChat/localScratch.ts";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import { observeShare } from "@host/app/mobile/mobilePublisher.ts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MobileQuestion } from "@codexbun/mobile-protocol/chats";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { verifyThreadPolicy } from "@host/codex/threads/threadPolicy.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { worktreeIdleForRecovery } from "@host/workspace/createWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
vi.mock("@host/codex/threads/threadPolicy.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@host/codex/threads/threadPolicy.ts")>()),
  verifyThreadPolicy: vi.fn(),
}));

const a = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const b = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.resetAllMocks();
});

it("returns an expanded project's thread catalog even if the foreground project changes mid-read", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-sidebar-nav-")));
  const source = join(root, "source");
  const expanded = join(root, "expanded");
  const target = join(root, "target");
  const store = createThreadStore(join(root, "index"));
  for (const project of [expanded, target, source]) {
    mkdirSync(project);
    store.select(project);
  }
  store.bind(expanded, a, "已有会话");
  const started = Promise.withResolvers<void>();
  const page = Promise.withResolvers<{
    data: { id: string; cwd: string; name: string; source: string; ephemeral: boolean }[];
  }>();
  const request = vi.fn(async () => {
    started.resolve();
    return await page.promise;
  });
  vi.mocked(openAppServer).mockResolvedValueOnce({ request, close: async () => {} });
  const host = createConcurrentWindowWorkspace(async () => [], { onEvent() {} }, undefined, store);
  const reading = host.getProjectThreads({ workspacePath: expanded });
  // Keep this promise handled until after the navigation and controlled reply.
  void reading.catch(() => {});
  try {
    await started.promise;
    await host.openSavedProject({ workspacePath: target, threadId: null });
    page.resolve({
      data: [{ id: b, cwd: expanded, name: "Codex 会话", source: "cli", ephemeral: false }],
    });
    await expect(reading).resolves.toMatchObject({
      threads: [
        { id: b, title: "Codex 会话" },
        { id: a, title: "已有会话" },
      ],
    });
    const renamed = host.editWorkspaceThread({
      workspacePath: expanded,
      threadId: b,
      action: { kind: "rename", title: "Renamed" },
    });
    expect(renamed.threads.find((row) => row.id === b)?.title).toBe("Renamed");
    const archived = host.editWorkspaceThread({
      workspacePath: expanded,
      threadId: a,
      action: { kind: "archive" },
    });
    expect(archived.activeThreadId).toBeNull();
    expect(archived.archivedThreads?.map((row) => row.id)).toContain(a);
    expect(host.getWorkspace()?.path).toBe(target);
    expect(store.lastWorkspace()).toBe(target);
    expect(request).toHaveBeenCalledWith("thread/list", expect.objectContaining({ cwd: expanded }));
    await expect(host.getProjectThreads({ workspacePath: root })).rejects.toThrow(/unknown/i);
  } finally {
    page.resolve({ data: [] });
    await reading.catch(() => {});
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("shares in-flight list results, refreshes before cleanup finishes, and drains on window close", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-sidebar-scan-")));
  const workspacePath = join(root, "project");
  mkdirSync(workspacePath);
  const store = createThreadStore(join(root, "index"));
  store.select(workspacePath);
  const started = Promise.withResolvers<void>();
  const page = Promise.withResolvers<{ data: unknown[] }>();
  const row = (id: string) => ({
    id,
    cwd: workspacePath,
    name: id,
    source: "cli",
    ephemeral: false,
  });
  const request = vi
    .fn()
    .mockImplementationOnce(() => {
      started.resolve();
      return page.promise;
    })
    .mockResolvedValue({ data: [row(b)] });
  const delayedCloses = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  const close = vi.fn(async () => {});
  for (const receipt of delayedCloses) close.mockImplementationOnce(() => receipt.promise);
  vi.mocked(openAppServer).mockResolvedValue({ request, close });
  const host = createConcurrentWindowWorkspace(async () => [], { onEvent() {} }, undefined, store);
  cleanup = async () => {
    page.resolve({ data: [] });
    for (const receipt of delayedCloses) receipt.resolve();
    await host.close();
    rmSync(root, { recursive: true, force: true });
  };

  await host.openSavedProject({ workspacePath, threadId: null });
  const sidebar = host.getProjectThreads({ workspacePath });
  await started.promise;
  const foreground = host.listWorkspaceThreads({ workspacePath });
  page.resolve({ data: [row(a)] });
  for (const list of await Promise.all([sidebar, foreground])) {
    expect(list.threads).toEqual([{ id: a, title: a }]);
  }
  expect(request).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalledTimes(1);
  await expect(host.listWorkspaceThreads({ workspacePath })).resolves.toMatchObject({
    threads: [{ id: b, title: b }],
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledTimes(2);

  // More reads can run while close is pending, up to the window's resource limit.
  for (let count = 0; count < 2; count++) await host.getProjectThreads({ workspacePath });
  expect(request).toHaveBeenCalledTimes(4);
  const queued = host.getProjectThreads({ workspacePath });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(request).toHaveBeenCalledTimes(4);
  delayedCloses[0]!.resolve();
  await queued;
  expect(request).toHaveBeenCalledTimes(5);

  const closing = host.close();
  const drained = vi.fn();
  void closing.then(drained);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(drained).not.toHaveBeenCalled();
  for (const receipt of delayedCloses) receipt.resolve();
  await closing;
  expect(drained).toHaveBeenCalledOnce();
});

it("discovers existing Codex Desktop threads after adding their folder through the picker", async () => {
  const parent = realpathSync.native(tmpdir());
  const root = realpathSync.native(mkdtempSync(join(parent, "codexbun-picker-catalog-")));
  const source = join(root, "source");
  const existing = join(root, "codex-project");
  mkdirSync(source);
  mkdirSync(existing);
  const store = createThreadStore(join(root, "index"));
  store.select(source);
  const pick = vi.fn(async () => [existing]);
  const request = vi.fn(async () => ({
    data: [
      {
        id: a,
        cwd: existing,
        name: "Existing Codex chat",
        source: "appServer",
        originator: "codex_atlas",
        ephemeral: false,
      },
    ],
  }));
  vi.mocked(openAppServer).mockResolvedValueOnce({ request, close: async () => {} });
  const host = createConcurrentWindowWorkspace(pick, { onEvent() {} }, undefined, store);
  try {
    await expect(host.selectWorkspace()).resolves.toMatchObject({ path: existing });
    expect(store.projectThreads(existing)).toMatchObject({ activeThreadId: null, threads: [] });
    await expect(host.listWorkspaceThreads({ workspacePath: existing })).resolves.toMatchObject({
      activeThreadId: null,
      threads: [{ id: a, title: "Existing Codex chat" }],
    });
    expect(request).toHaveBeenCalledWith(
      "thread/list",
      expect.objectContaining({ cwd: existing, currentAccountOnly: true }),
    );
    expect(store.projectThreads(existing).threads).toEqual([]);
  } finally {
    await host.close();
    if (root.startsWith(join(parent, "codexbun-picker-catalog-")))
      rmSync(root, { recursive: true, force: true });
  }
});

it.each(["models", "skills"] as const)(
  "opens a blank project before the idle source's %s discovery finishes shutdown",
  async (kind) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-project-nav-")));
    const project = join(root, "one"),
      other = join(root, "two");
    mkdirSync(project);
    mkdirSync(other);
    const store = createThreadStore(join(root, "index"));
    store.select(other);
    store.select(project);
    const stopped = Promise.withResolvers<void>();
    const close = vi.fn(() => stopped.promise);
    vi.mocked(openAppServer).mockResolvedValueOnce({
      request: vi.fn(async (method) =>
        method === "config/read"
          ? { config: {} }
          : kind === "skills"
            ? { data: [{ cwd: project, skills: [], errors: [] }] }
            : { data: [] },
      ),
      close,
    });
    const host = createConcurrentWindowWorkspace(
      async () => [],
      { onEvent() {} },
      undefined,
      store,
    );
    let discovery: Promise<unknown> | undefined;
    let navigation: Promise<unknown> | undefined;
    try {
      discovery = (
        kind === "models"
          ? host.listComposerCatalog({ workspacePath: project })
          : host.listComposerResources({ workspacePath: project, kind })
      ).catch(() => undefined);
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      let switched = false;
      navigation = host.openSavedProject({ workspacePath: other, threadId: null }).then(() => {
        switched = true;
      });
      await vi.waitFor(() => expect(switched).toBe(true));
      expect(host.getWorkspace()?.path).toBe(other);
      expect(await host.getConversationHistory({ workspacePath: other })).toEqual([]);
      expect(store.projectThreads(other).activeThreadId).toBeNull();
      expect(openAppServer).toHaveBeenCalledOnce();

      // The retired source is still owned: closing the window must join its cleanup.
      let closed = false;
      const closing = host.close().then(() => {
        closed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(closed).toBe(false);
      stopped.resolve();
      await Promise.all([closing, discovery]);
      expect(close).toHaveBeenCalledOnce();
    } finally {
      stopped.resolve();
      await navigation;
      await discovery;
      await host.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("closes discovery and unregisters the lane even when releasing its worktree fails", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-close-failure-")));
  const project = join(root, "project");
  mkdirSync(project);
  const store = createThreadStore(join(root, "index"));
  store.select(project);
  const stopped = Promise.withResolvers<void>();
  const close = vi.fn(() => stopped.promise);
  vi.mocked(openAppServer).mockResolvedValueOnce({
    request: vi.fn(async () => ({ data: [] })),
    close,
  });
  const leave = vi.fn(() => {
    throw new Error("activity marker unavailable");
  });
  const host = createConcurrentWindowWorkspace(
    async () => [],
    {
      onEvent() {},
      worktreeRecovery: { enter: vi.fn(), leave, enroll: vi.fn() },
    },
    undefined,
    store,
  );
  const discovery = host.listComposerCatalog({ workspacePath: project }).catch(() => undefined);
  try {
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(worktreeIdleForRecovery(project)).toBe(false);
    const closing = host.close();
    expect(host.close()).toBe(closing);
    expect(leave).not.toHaveBeenCalled();
    expect(worktreeIdleForRecovery(project)).toBe(false);
    stopped.resolve();
    await expect(closing).rejects.toThrow(AggregateError);
    expect(leave).toHaveBeenCalledExactlyOnceWith(project);
    expect(worktreeIdleForRecovery(project)).toBe(true);
  } finally {
    stopped.resolve();
    await discovery;
    await host.close().catch(() => {});
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps at most four lanes while retired discovery processes are still closing", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-project-cap-")));
  const projects = Array.from({ length: 5 }, (_, i) => join(root, String(i)));
  const store = createThreadStore(join(root, "index"));
  for (const project of [...projects].reverse()) {
    mkdirSync(project);
    store.select(project);
  }
  const drains = projects.map(() => Promise.withResolvers<void>());
  const closes = projects.map((_, i) => vi.fn(() => drains[i]!.promise));
  vi.mocked(openAppServer).mockImplementation(async ({ workspace }) => ({
    request: vi.fn(async () => ({ data: [{ cwd: workspace, skills: [], errors: [] }] })),
    close: closes[projects.indexOf(workspace)]!,
  }));
  const host = createConcurrentWindowWorkspace(async () => [], { onEvent() {} }, undefined, store);
  let navigation: Promise<unknown> | undefined;
  try {
    for (let i = 0; i < 4; i++) {
      await host.listComposerResources({ workspacePath: projects[i]!, kind: "skills" });
      if (i < 3) await host.openSavedProject({ workspacePath: projects[i + 1]!, threadId: null });
    }
    let switched = false;
    navigation = host.openSavedProject({ workspacePath: projects[4]!, threadId: null }).then(() => {
      switched = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(switched).toBe(false);
    expect(host.getWorkspace()?.path).toBe(projects[3]);
    expect(openAppServer).toHaveBeenCalledTimes(4);
    drains[3]!.resolve();
    await navigation;
    expect(host.getWorkspace()?.path).toBe(projects[4]);
    expect(openAppServer).toHaveBeenCalledTimes(4);
  } finally {
    drains.forEach((drain) => drain.resolve());
    await navigation;
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function setup(
  fullAccess = false,
  options: Partial<NonNullable<Parameters<typeof createConcurrentWindowWorkspace>[1]>> = {},
  observe?: (event: DesktopConversationEvent) => void,
) {
  const root = mkdtempSync(join(tmpdir(), "codexbun-window-"));
  const workspacePath = realpathSync.native(process.cwd());
  const store = createThreadStore(root);
  const events: DesktopConversationEvent[] = [];
  const host = createConcurrentWindowWorkspace(
    async () => [workspacePath],
    { onEvent: () => {} },
    (event) => events.push(event),
    store,
  );
  cleanup = async () => {
    try {
      await host.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  store.select(workspacePath);
  store.bind(workspacePath, a);
  store.activate(workspacePath, null);
  store.bind(workspacePath, b);
  store.activate(workspacePath, a);
  // Construct after seeding lastWorkspace so the first history read uses the startup route.
  await host.close();
  const sideProgress = vi.fn();
  const window = createConcurrentWindowWorkspace(
    async () => [workspacePath],
    { onEvent: () => {}, onSideChatProgress: sideProgress, ...options },
    (event) => {
      events.push(event);
      observe?.(event);
    },
    store,
    join(realpathSync.native(root), "local"),
  );
  cleanup = async () => {
    try {
      await window.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  const policy = vi.mocked(verifyThreadPolicy).mockResolvedValueOnce(a);
  policy.mockResolvedValueOnce(b);
  if (fullAccess) policy.mockResolvedValueOnce(a);

  const transports = new Map<
    string,
    {
      finish: (threadId: string, status: string) => void;
      onUserInput: NonNullable<Parameters<typeof openAppServer>[0]["onUserInput"]>;
      methods: string[];
      close: ReturnType<typeof vi.fn>;
    }
  >();
  const historyReads: { workspace: string; threadId: string }[] = [];
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    const methods: string[] = [];
    const close = vi.fn(async () => {});
    let turns = 0;
    const request = vi.fn(async (method: string, params: Record<string, unknown>) => {
      methods.push(method);
      // Named zero-turn chats are absent in the engine index.
      if (method === "thread/list") return { data: [], nextCursor: null };
      if (method === "thread/read") {
        historyReads.push({ workspace: options.workspace, threadId: String(params.threadId) });
        return {
          thread: {
            id: String(params.threadId),
            cwd: workspacePath,
            ephemeral: false,
            archived: false,
            turns: [],
          },
        };
      }
      if (method === "thread/resume" || method === "thread/start") {
        const id = method === "thread/start" ? a : String(params.threadId);
        transports.set(id, {
          methods,
          close,
          onUserInput: options.onUserInput!,
          finish: (threadId, status) =>
            options.onNotification?.({
              method: "turn/completed",
              params: { threadId, turn: { id: `turn-${turns}`, status } },
            }),
        });
        return { thread: { id, cwd: options.workspace, ephemeral: false, turns: [] } };
      }
      if (method === "turn/start") return { turn: { id: `turn-${++turns}` } };
      if (method === "turn/steer") return { turnId: params.expectedTurnId };
      if (method === "turn/interrupt") return {};
      throw new Error(`Unexpected request: ${method}`);
    });
    return { request, close } as Awaited<ReturnType<typeof openAppServer>>;
  });

  await window.getConversationHistory({ workspacePath });
  const ownerA = { workspacePath, requestId: "request-a", threadId: a, turnId: "turn-1" };
  const ownerB = { workspacePath, requestId: "request-b", threadId: b, turnId: "turn-1" };
  const start = (owner: typeof ownerA, permissionMode?: "full-access") =>
    window.submitMessage({
      workspacePath,
      requestId: owner.requestId,
      text: "开始",
      expectedThreadId: owner.threadId,
      permissionMode,
    });
  const waitForEvent = (requestId: string, type: DesktopConversationEvent["event"]["type"]) =>
    vi.waitFor(() =>
      expect(
        events.some((message) => message.requestId === requestId && message.event.type === type),
      ).toBe(true),
    );
  const finish = (threadId: string, status = "completed", reportedThreadId = threadId) =>
    transports.get(threadId)!.finish(reportedThreadId, status);
  return {
    window,
    sideProgress,
    store,
    workspacePath,
    ownerA,
    ownerB,
    start,
    waitForEvent,
    finish,
    events,
    transports,
    historyReads,
  };
}

it.each([
  [false, null],
  [true, null],
  [true, b],
] as const)(
  "opens a chat without waiting for a completed conversation to close (same project: %s, target: %s)",
  async (sameProject, threadId) => {
    const { window, store, workspacePath, ownerA, start, waitForEvent, finish, transports } =
      await setup();
    start(ownerA);
    await waitForEvent(ownerA.requestId, "turn");
    finish(a);
    await waitForEvent(ownerA.requestId, "completed");
    // Completion is published before the send promise releases its navigation reservation.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const stopped = Promise.withResolvers<void>();
    transports.get(a)!.close.mockImplementation(() => stopped.promise);
    const other = sameProject ? workspacePath : realpathSync.native(tmpdir());
    if (!sameProject) store.select(other);
    try {
      let switched = false;
      const selection = sameProject
        ? window.activateWorkspaceThread({ workspacePath, threadId })
        : window.openSavedProject({ workspacePath: other, threadId: null });
      const navigation = selection.then(() => {
        switched = true;
      });
      await vi.waitFor(() => expect(switched).toBe(true));
      expect(window.getWorkspace()?.path).toBe(other);
      expect(await window.getConversationHistory({ workspacePath: other })).toEqual([]);
      expect(store.projectThreads(other).activeThreadId).toBe(threadId);
      expect(transports.get(a)!.close).toHaveBeenCalledOnce();
      stopped.resolve();
      await navigation;
    } finally {
      stopped.resolve();
    }
  },
);

it("stages destination history before same-project conversation selection completes", async () => {
  const { window, workspacePath, historyReads } = await setup();
  const initial = historyReads.length;

  await expect(
    window.activateWorkspaceThread({ workspacePath, threadId: b }),
  ).resolves.toMatchObject({
    activeThreadId: b,
  });
  expect(historyReads.slice(initial)).toEqual([{ workspace: workspacePath, threadId: b }]);

  await expect(window.getStagedRouteSnapshot(workspacePath)).resolves.toMatchObject({
    threadId: b,
    turns: [],
  });
  expect(historyReads.slice(initial)).toEqual([{ workspace: workspacePath, threadId: b }]);
});

it("a rejected destination history keeps the original project selected and usable", async () => {
  const { window, store, workspacePath } = await setup();
  const other = realpathSync.native(tmpdir());
  store.select(other);
  store.bind(other, b);
  store.select(workspacePath);
  vi.mocked(openAppServer).mockRejectedValueOnce(new Error("destination unavailable"));
  await expect(window.openSavedProject({ workspacePath: other, threadId: b })).rejects.toThrow();
  expect(window.getWorkspace()?.path).toBe(workspacePath);
  expect(store.lastWorkspace()).toBe(workspacePath);
  expect(store.projectThreads(workspacePath).activeThreadId).toBe(a);
  expect(await window.getConversationHistory({ workspacePath })).toEqual([]);
});

it("switches a running local chat to a project and back without reopening its transport", async () => {
  const { window, workspacePath, ownerB, start, waitForEvent, transports, finish } = await setup();
  const local = await window.startLocalChat();
  await window.getConversationHistory({ workspacePath: local.path });
  const owner = { workspacePath: local.path, requestId: "local", threadId: a, turnId: "turn-1" };
  window.submitMessage({
    workspacePath: local.path,
    requestId: owner.requestId,
    expectedThreadId: null,
    text: "本地消息",
  });
  await expect(window.startLocalChat()).rejects.toThrow();
  await waitForEvent(owner.requestId, "turn");
  expect(window.listSavedLocalChats()).toMatchObject([{ id: a }]);
  expect(window.localChatTitle(a)).toBe("本地消息");
  await window.openSavedProject({ workspacePath, threadId: b });
  await window.getConversationHistory({ workspacePath });
  start(ownerB);
  await waitForEvent(ownerB.requestId, "turn");
  const calls = vi.mocked(openAppServer).mock.calls.length;
  await window.interruptTurn(owner);
  expect(transports.get(a)?.methods).toContain("turn/interrupt");
  expect(transports.get(b)?.methods).not.toContain("turn/interrupt");
  expect(await window.startLocalChat({ threadId: a })).toEqual(local);
  expect(openAppServer).toHaveBeenCalledTimes(calls);
  const blank = await window.startLocalChat();
  expect(blank.path).not.toBe(local.path);
  expect(await window.startLocalChat({ threadId: a })).toEqual(local);
  expect(transports.get(a)?.close).not.toHaveBeenCalled();
  finish(a, "interrupted");
  await waitForEvent(owner.requestId, "interrupted");
});

it.each(["local", "mobile"] as const)(
  "projects local but not unconfigured mobile ordinary questions (origin: %s)",
  async (origin) => {
    const { window, workspacePath, waitForEvent, finish, events, transports } = await setup();
    const local = origin === "local" ? await window.startLocalChat() : undefined;
    const path = local?.path ?? workspacePath;
    if (local) await window.getConversationHistory({ workspacePath: path });
    const owner = {
      workspacePath: path,
      requestId: `request-${origin}`,
      threadId: a,
      turnId: "turn-1",
    };
    window.submitMessage(
      {
        workspacePath: path,
        requestId: owner.requestId,
        expectedThreadId: local ? null : a,
        text: "Start",
      },
      local ? undefined : "mobile",
    );
    await waitForEvent(owner.requestId, "turn");
    const reply = vi.fn(() => true);
    askOrdinaryQuestion(transports.get(a)!.onUserInput, owner, reply);
    if (local) {
      await waitForEvent(owner.requestId, "planQuestionRequested");
      const prompt = events.find(({ event }) => event.type === "planQuestionRequested")?.event;
      if (prompt?.type !== "planQuestionRequested") throw new Error("Missing question");
      expect(
        window.answerPlanQuestion({
          ...owner,
          itemId: prompt.itemId,
          questionKey: prompt.questionKey,
          answers: { scope: "Current" },
        }),
      ).toEqual({ answered: true });
      expect(reply).toHaveBeenCalledExactlyOnceWith({ scope: { answers: ["Current"] } });
    } else {
      expect(reply).toHaveBeenCalledExactlyOnceWith();
      expect(events.some(({ event }) => event.type === "planQuestionRequested")).toBe(false);
    }
    finish(a);
    await waitForEvent(owner.requestId, "completed");
  },
);

it.each(["mobile", "desktop"] as const)(
  "answers an ordinary question from a configured mobile turn only once (%s wins)",
  async (winner) => {
    let bridge: ReturnType<typeof chatBridge> | undefined;
    const { window, store, workspacePath, ownerA, waitForEvent, finish, events, transports } =
      await setup(
        false,
        { mobileQuestionsAvailable: () => Boolean(bridge?.approvals) },
        (message) => bridge?.observe(message),
      );
    bridge = chatBridge(window, store, vi.fn());
    try {
      const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
      const rows = (await bridge.dispatch({ action: "threads", route: project.id })) as {
        id: string;
        name: string;
      }[];
      const title = store
        .projectThreads(workspacePath)
        .threads.find((thread) => thread.id === a)?.title;
      const route = rows.find((row) => row.name === title)!.id;
      const owner = { ...ownerA, requestId: "mobile-ordinary-question" };
      await bridge.dispatch({
        action: "send",
        route,
        op: owner.requestId,
        text: "Start",
        options: { permissionMode: "request-approval" },
      });
      await waitForEvent(owner.requestId, "turn");
      const reply = vi.fn(() => true);
      askOrdinaryQuestion(transports.get(a)!.onUserInput, owner, reply);
      await waitForEvent(owner.requestId, "planQuestionRequested");
      const message = events.find(
        ({ requestId, event }) =>
          requestId === owner.requestId && event.type === "planQuestionRequested",
      );
      expect(message?.questionPermissionMode).toBe("request-approval");
      const prompt = message?.event;
      if (prompt?.type !== "planQuestionRequested") throw new Error("Missing question");
      expect(prompt).toMatchObject({ mode: "default", threadId: a, turnId: owner.turnId });
      const list = { action: "questions", route };
      const questions = (await bridge.dispatch(list)) as MobileQuestion[];
      expect(questions).toMatchObject([
        { mode: "default", permissionMode: "request-approval", questions: prompt.questions },
      ]);
      const desktop = () =>
        window.answerPlanQuestion({
          ...owner,
          itemId: prompt.itemId,
          questionKey: prompt.questionKey,
          answers: { scope: "All" },
        });
      const authorize = Promise.withResolvers<void>();
      const commit = vi.fn(() => authorize.promise);
      const phone = bridge.dispatch(
        { action: "answerQuestion", route, op: questions[0]!.id, text: { scope: "Current" } },
        commit,
      );
      const result = Promise.allSettled([phone]);
      expect(commit).toHaveBeenCalledOnce();
      try {
        expect(reply).not.toHaveBeenCalled();
        if (winner === "desktop") expect(desktop()).toEqual({ answered: true });
      } finally {
        authorize.resolve();
      }
      if (winner === "mobile") {
        expect(await result).toEqual([{ status: "fulfilled", value: { answered: true } }]);
        expect(desktop).toThrow("问题已失效。");
      } else {
        expect(await result).toMatchObject([{ status: "rejected" }]);
      }
      expect(reply).toHaveBeenCalledExactlyOnceWith({
        scope: { answers: [winner === "mobile" ? "Current" : "All"] },
      });
      expect(await bridge.dispatch(list)).toEqual([]);
      expect(
        events.filter(
          ({ requestId, event }) =>
            requestId === owner.requestId && event.type === "planQuestionClosed",
        ),
      ).toHaveLength(1);
      finish(a);
      await waitForEvent(owner.requestId, "completed");
    } finally {
      await bridge.close();
    }
  },
);

function askOrdinaryQuestion(
  onUserInput: NonNullable<Parameters<typeof openAppServer>[0]["onUserInput"]>,
  owner: { threadId: string; turnId: string },
  reply: () => boolean,
) {
  onUserInput(
    {
      method: "item/tool/requestUserInput",
      id: "request",
      params: {
        threadId: owner.threadId,
        turnId: owner.turnId,
        itemId: "question",
        isBlocking: false,
        questions: [
          {
            id: "scope",
            header: "Scope",
            question: "Which scope?",
            isOther: false,
            isSecret: false,
            options: [
              { label: "Current", description: "Use the current scope" },
              { label: "All", description: "Use the full scope" },
            ],
          },
        ],
      },
    },
    reply,
  );
}

it("keeps a background ordinary question with its owning project chat when switching threads", async () => {
  const { window, workspacePath, ownerA, ownerB, start, waitForEvent, finish, events, transports } =
    await setup();
  start(ownerA);
  await waitForEvent(ownerA.requestId, "turn");
  await window.activateWorkspaceThread({ workspacePath, threadId: b });
  const reply = vi.fn(() => true);
  askOrdinaryQuestion(transports.get(a)!.onUserInput, ownerA, reply);
  await waitForEvent(ownerA.requestId, "planQuestionRequested");
  const prompt = events.find(({ event }) => event.type === "planQuestionRequested")?.event;
  if (prompt?.type !== "planQuestionRequested") throw new Error("Missing question");
  const answer = {
    itemId: prompt.itemId,
    questionKey: prompt.questionKey,
    answers: { scope: "Current" },
  };
  expect(() => window.answerPlanQuestion({ ...ownerB, ...answer })).toThrow();
  expect(reply).not.toHaveBeenCalled();
  await window.activateWorkspaceThread({ workspacePath, threadId: a });
  expect(window.answerPlanQuestion({ ...ownerA, ...answer })).toEqual({ answered: true });
  expect(reply).toHaveBeenCalledExactlyOnceWith({ scope: { answers: ["Current"] } });
  expect(() => window.answerPlanQuestion({ ...ownerA, ...answer })).toThrow();
  finish(a);
  await waitForEvent(ownerA.requestId, "completed");
});

// Single-workspace FIFO tests do not cover changing the persisted selection while
// two same-project transports own turns with the same turn ID.
it("isolates exact same-project owners and drains the detached FIFO without changing the selected thread", async () => {
  const {
    window,
    store,
    workspacePath,
    ownerA,
    ownerB,
    start,
    waitForEvent,
    finish,
    events,
    transports,
  } = await setup(true);
  start(ownerA, "full-access");
  await expect(window.activateWorkspaceThread({ workspacePath, threadId: b })).rejects.toThrow();
  await waitForEvent(ownerA.requestId, "turn");
  for (const id of ["queued-a", "cancel-a"])
    window.queueMessage({ ...ownerA, queuedRequestId: id, text: id });
  const fullAccessTransport = transports.get(a)!;

  await expect(
    window.activateWorkspaceThread({ workspacePath, threadId: b }),
  ).resolves.toMatchObject({ activeThreadId: b });
  expect(fullAccessTransport.close).not.toHaveBeenCalled();
  await window.getConversationHistory({ workspacePath });
  start(ownerB);
  await waitForEvent(ownerB.requestId, "turn");
  expect(() =>
    window.queueMessage({ ...ownerB, queuedRequestId: ownerA.requestId, text: "duplicate" }),
  ).toThrow();
  expect(() =>
    window.queueMessage({ ...ownerB, queuedRequestId: "queued-a", text: "duplicate" }),
  ).toThrow();
  expect(() => window.queueMessage({ ...ownerB, queuedRequestId: "queued-b", text: "" })).toThrow();
  window.queueMessage({ ...ownerB, queuedRequestId: "queued-b", text: "仅发送给 B" });

  await expect(window.steerTurn({ ...ownerA, threadId: b, text: "错误归属" })).rejects.toThrow();
  await expect(window.interruptTurn({ ...ownerA, turnId: "wrong-turn" })).rejects.toThrow();
  expect(() => window.cancelQueuedMessage({ ...ownerB, queuedRequestId: "cancel-a" })).toThrow();
  await expect(window.steerTurn({ ...ownerA, text: "后台追加" })).resolves.toEqual({
    turnId: ownerA.turnId,
  });
  expect(fullAccessTransport.methods).toContain("turn/steer");
  expect(transports.get(b)!.methods).not.toContain("turn/steer");

  finish(a, "completed", b);
  expect(events.some((message) => message.event.type === "queuedMessageStarting")).toBe(false);
  finish(a);
  await waitForEvent("queued-a", "turn");
  expect(window.cancelQueuedMessage({ ...ownerA, queuedRequestId: "cancel-a" })).toEqual({
    cancelled: true,
  });
  expect(vi.mocked(verifyThreadPolicy).mock.calls.map((call) => call[2])).toEqual([
    "full-access",
    "read-only",
    "read-only",
  ]);
  expect(store.projectThreads(workspacePath).activeThreadId).toBe(b);
  expect(events).toContainEqual({
    workspacePath,
    requestId: "queued-a",
    event: { type: "queuedMessageStarting", origin: ownerA, after: ownerA },
  });
  finish(a);
  await waitForEvent("queued-a", "completed");
  await vi.waitFor(() => expect(transports.get(a)!.close).toHaveBeenCalled());
  expect(() =>
    window.queueMessage({ ...ownerB, queuedRequestId: "queued-a", text: "duplicate" }),
  ).toThrow();
  expect(() =>
    window.queueMessage({ ...ownerB, queuedRequestId: "cancel-a", text: "duplicate" }),
  ).toThrow();
  expect(transports.get(b)!.close).not.toHaveBeenCalled();
  finish(b);
  await waitForEvent("queued-b", "turn");
});

// Reopening a retained owner must neither start another transport nor let a
// foreground metadata edit archive the live detached owner.
it("reselects a retained saved thread without resuming it twice and routes controls to the new background owner", async () => {
  const { window, store, workspacePath, ownerA, ownerB, start, waitForEvent, transports } =
    await setup();
  start(ownerA);
  await waitForEvent(ownerA.requestId, "turn");
  await window.openSavedProject({ workspacePath, threadId: b });
  expect(() =>
    window.editWorkspaceThread({ workspacePath, threadId: a, action: { kind: "archive" } }),
  ).toThrow();
  await window.getConversationHistory({ workspacePath });
  start(ownerB);
  await waitForEvent(ownerB.requestId, "turn");
  const opens = vi.mocked(openAppServer).mock.calls.length;

  await window.openSavedProject({ workspacePath, threadId: a });
  expect(openAppServer).toHaveBeenCalledTimes(opens);
  expect(store.projectThreads(workspacePath).activeThreadId).toBe(a);
  expect(() => window.getConversationHistory({ workspacePath })).toThrow();
  await expect(window.interruptTurn({ ...ownerA, threadId: b })).rejects.toThrow();
  await expect(window.interruptTurn(ownerB)).resolves.toEqual({ requested: true });
  expect(transports.get(b)!.methods).toContain("turn/interrupt");
  expect(transports.get(a)!.methods).not.toContain("turn/interrupt");
});

it("projects a confirmed engine failure through the window owner rather than guessing from error text", async () => {
  const { workspacePath, ownerA, start, waitForEvent, finish, events } = await setup();
  start(ownerA);
  await waitForEvent(ownerA.requestId, "turn");
  finish(ownerA.threadId, "failed");
  await waitForEvent(ownerA.requestId, "error");
  const states: string[] = [];
  const share = observeShare(workspacePath, "PC", "Task", (snapshot) =>
    states.push(snapshot.state),
  );
  events.forEach(share);
  expect(states).toEqual(["running", "failed"]);
});

it.each(["synchronous notification", "asynchronous close"])(
  "returns the committed project and lets it start a side chat after %s fails",
  async (failurePath) => {
    const failure = new Error(`old side chat ${failurePath} failed`);
    const oldRequestId = "old-side";
    const { window, workspacePath, store, waitForEvent } = await setup(false, {}, (message) => {
      if (
        failurePath === "synchronous notification" &&
        message.requestId === oldRequestId &&
        message.event.type === "interrupted"
      )
        throw failure;
    });
    const target = realpathSync.native(tmpdir());
    store.select(target);
    store.select(workspacePath);
    const close = Promise.withResolvers<void>();
    const stop = vi.fn(() => close.promise);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sideId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    function prepareSideChat(path: string, close: () => Promise<void>) {
      vi.mocked(verifyThreadPolicy).mockReset().mockResolvedValueOnce(sideId);
      const connected = Promise.withResolvers<Parameters<typeof openAppServer>[0]>();
      vi.mocked(openAppServer).mockImplementationOnce(async (wire) => {
        connected.resolve(wire);
        return {
          close,
          async request(method: string) {
            if (method === "thread/start") return { thread: { id: sideId, cwd: path } };
            if (method === "turn/start") return { turn: { id: "turn-1" } };
            throw new Error(method);
          },
        };
      });
      return connected.promise;
    }
    function send(path: string, requestId: string) {
      return window.sendSideChat({
        workspacePath: path,
        requestId,
        text: "side message",
        conversationId: "side-tab",
        permissionMode: "request-approval",
        expectedThreadId: null,
      });
    }
    try {
      void prepareSideChat(workspacePath, stop);
      const old = send(workspacePath, oldRequestId).catch(() => undefined);
      await waitForEvent(oldRequestId, "turn");
      const route = window.openSavedProject({ workspacePath: target, threadId: null });
      const switched = expect(route).resolves.toMatchObject({ path: target });
      await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
      expect(window.getWorkspace()?.path).toBe(target);
      expect(store.lastWorkspace()).toBe(target);
      if (failurePath === "asynchronous close") close.reject(failure);
      else close.resolve();
      await switched;
      await old;
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("侧聊"),
        expect.any(AggregateError),
      );

      const nextWire = prepareSideChat(target, async () => {});
      const next = send(target, "next-side");
      const reply = next.then(
        (value) => value,
        (error) => error,
      );
      await waitForEvent("next-side", "turn");
      const wire = await nextWire;
      expect(wire.workspace).toBe(target);
      wire.onNotification({
        method: "item/agentMessage/delta",
        params: { threadId: sideId, turnId: "turn-1", itemId: "x", delta: "new project reply" },
      });
      wire.onNotification({
        method: "turn/completed",
        params: { threadId: sideId, turn: { id: "turn-1", status: "completed" } },
      });
      await waitForEvent("next-side", "completed");
      expect(await reply).toMatchObject({ text: "new project reply" });
    } finally {
      close.resolve();
      warn.mockRestore();
    }
  },
);

it("preserves the project side turn and its receipt when the concurrent main lane is retired", async () => {
  const confirmDesktopAction = vi.fn(async () => true);
  let bridge: ReturnType<typeof chatBridge> | undefined;
  let reviewRemotely = false;
  const reviewMobileTool: NonNullable<
    NonNullable<Parameters<typeof createConcurrentWindowWorkspace>[1]>["reviewMobileTool"]
  > = (path, thread, message, signal, current, allowSession, local) =>
    reviewRemotely && bridge
      ? bridge.approvals.reviewPlugin(
          path,
          thread,
          message,
          signal,
          undefined,
          current,
          allowSession,
        )
      : (local?.(signal) ?? Promise.resolve("deny"));
  const {
    window,
    workspacePath,
    ownerA,
    start,
    waitForEvent,
    finish,
    events,
    sideProgress,
    transports,
    store,
  } = await setup(false, {
    fullAccessAvailable: () => false,
    confirmDesktopAction,
    reviewMobileTool,
  });
  start(ownerA);
  await waitForEvent(ownerA.requestId, "turn");
  const sideId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  vi.mocked(verifyThreadPolicy).mockReset().mockResolvedValueOnce(sideId);
  const closeSide = vi.fn(async () => {});
  const request = vi.fn(async (method: string) => {
    if (method === "thread/start") return { thread: { id: sideId, cwd: workspacePath } };
    if (method === "mcpServerStatus/list") return { data: [] };
    if (method !== "turn/start") throw new Error(method);
    return { turn: { id: "turn-1" } };
  });
  vi.mocked(openAppServer).mockImplementationOnce(async () => ({ request, close: closeSide }));
  const scope = {
    workspacePath,
    requestId: "side-request",
    text: "side only",
    conversationId: "side-tab",
    permissionMode: "request-approval" as const,
    expectedThreadId: null,
  };
  const opens = vi.mocked(openAppServer).mock.calls.length;
  await expect(
    window.sendSideChat({ ...scope, requestId: "blocked-side", permissionMode: "full-access" }),
  ).rejects.toThrow("已关闭完全访问");
  expect(openAppServer).toHaveBeenCalledTimes(opens);
  const reply = window.sendSideChat(scope);
  const settled = reply.then(
    (value) => value.text,
    (e: Error) => e.message,
  );
  await vi.waitFor(() =>
    expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/start", "turn/start"]),
  );
  const wire = vi.mocked(openAppServer).mock.lastCall![0];
  expect(wire.onFileApproval).toBeTypeOf("function");
  await window.activateWorkspaceThread({ workspacePath, threadId: b });
  finish(a);
  await waitForEvent(ownerA.requestId, "completed");
  await vi.waitFor(() => expect(transports.get(a)!.close).toHaveBeenCalled());
  expect(closeSide).not.toHaveBeenCalled();
  await expect(window.sendSideChat({ ...scope, requestId: "another-side" })).rejects.toThrow(
    /侧聊已切换|侧聊正忙/,
  );
  bridge = chatBridge(window, store, vi.fn());
  try {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const sideRoute = async () => {
      const routes = (await bridge!.dispatch({ action: "threads", route: project.id })) as {
        id: string;
        name: string;
      }[];
      const route = routes.find(({ name }) => name === "侧聊审批");
      if (!route) throw new Error("Missing mobile side-chat approval route");
      return route.id;
    };
    for (const target of ["desktop", "mobile"] as const) {
      const params = { threadId: sideId, turnId: "turn-1", itemId: `file-${target}` };
      wire.onNotification({
        method: "item/started",
        params: {
          ...params,
          item: {
            id: params.itemId,
            type: "fileChange",
            status: "inProgress",
            changes: [{ path: "notes.txt", kind: { type: "add" }, diff: "synthetic" }],
          },
        },
      });
      const decided = vi.fn();
      wire.onFileApproval!(
        { id: params.itemId, method: "item/fileChange/requestApproval", params },
        decided,
      );
      const event = await vi.waitFor(() => {
        const approval = events.findLast(
          (message) =>
            message.requestId === scope.requestId &&
            message.event.type === "fileApprovalRequested" &&
            message.event.itemId === params.itemId,
        )?.event;
        if (approval?.type !== "fileApprovalRequested") {
          throw new Error(`Missing ${target} side file approval`);
        }
        return approval;
      });
      const answer = {
        ...params,
        workspacePath,
        requestId: scope.requestId,
        approvalKey: event.approvalKey,
        decision: "decline" as const,
      };
      expect(() => window.decideFileApproval({ ...answer, threadId: b })).toThrow();
      if (target === "desktop")
        expect(window.decideFileApproval(answer)).toEqual({ answered: true });
      else {
        bridge.observe({ workspacePath, requestId: scope.requestId, sideChat: true, event });
        expect(
          await bridge.dispatch({
            action: "decideApproval",
            route: await sideRoute(),
            op: event.approvalKey,
            text: "decline",
          }),
        ).toEqual({ answered: true });
      }
      expect(decided).toHaveBeenCalledExactlyOnceWith("decline");
      expect(() => window.decideFileApproval(answer)).toThrow();
    }
    const plugin = {
      method: "mcpServer/elicitation/request",
      params: {
        threadId: sideId,
        turnId: "turn-1",
        mode: "form",
        serverName: "fixture-plugin",
        message: "Review synthetic tool",
        requestedSchema: { type: "object", properties: {} },
        _meta: {
          codex_approval_kind: "mcp_tool_call",
          tool_name: "read_fixture",
          tool_params: { file: "sample.txt" },
        },
      },
    };
    const signal = new AbortController().signal;
    await expect(
      wire.onDesktopElicitation!({ ...plugin, params: { ...plugin.params, threadId: b } }, signal),
    ).resolves.toBe(false);
    expect(confirmDesktopAction).not.toHaveBeenCalled();
    await expect(wire.onDesktopElicitation!(plugin, signal)).resolves.toBe(true);
    expect(confirmDesktopAction).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: expect.stringContaining('"file":"sample.txt"') }),
      expect.any(AbortSignal),
    );
    reviewRemotely = true;
    const reviewed = wire.onDesktopElicitation!(plugin, signal);
    const route = await vi.waitFor(sideRoute);
    const [row] = (await bridge.dispatch({ action: "approvals", route })) as {
      id: string;
      kind: string;
      details: string;
    }[];
    expect(row).toMatchObject({ kind: "plugin", details: expect.stringContaining("read_fixture") });
    expect(
      await bridge.dispatch({ action: "decideApproval", route, op: row.id, text: "decline" }),
    ).toEqual({ answered: true });
    await expect(reviewed).resolves.toBe(false);
    expect(confirmDesktopAction).toHaveBeenCalledTimes(1);
  } finally {
    await bridge.close();
  }
  wire.onNotification({
    method: "item/agentMessage/delta",
    params: { threadId: sideId, turnId: "turn-1", itemId: "x", delta: "side answer" },
  });
  await vi.waitFor(() =>
    expect(sideProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        workspacePath,
        requestId: scope.requestId,
        threadId: sideId,
        turnId: "turn-1",
        text: "side answer",
        conversationId: scope.conversationId,
      }),
    ),
  );
  wire.onNotification({
    method: "turn/completed",
    params: { threadId: sideId, turn: { id: "turn-1", status: "completed" } },
  });
  expect(await settled).toBe("side answer");
  expect(events.filter((e) => e.requestId === scope.requestId).every((e) => e.sideChat)).toBe(true);
  expect(store.projectThreads(workspacePath).activeThreadId).toBe(b);
  await window.close();
  expect(closeSide).toHaveBeenCalledOnce();
});

it("routes mobile sends to a second thread without moving the displayed or persisted selection", async () => {
  const { window, store, workspacePath, finish, waitForEvent, events } = await setup();
  const announce = vi.fn();
  const bridge = chatBridge(window, store, announce);
  const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
  const rows = (await bridge.dispatch({ action: "threads", route: project.id })) as {
    id: string;
    name: string;
  }[];
  const route = rows.find(
    (t) => t.name === store.projectThreads(workspacePath).threads.find((t) => t.id === a)?.title,
  )!.id;
  const op = "phone-desktop-integration";
  await bridge.dispatch({ action: "send", route, op, text: "hello from phone" });
  await waitForEvent(op, "turn");
  finish(a, "completed");
  await waitForEvent(op, "completed");
  events.forEach(bridge.observe);
  expect(await bridge.dispatch({ action: "progress", route, op })).toEqual({
    status: "completed",
    reply: "",
    turnAccepted: true,
  });
  expect(announce).toHaveBeenCalledOnce();
  const second = rows.find((row) => row.id !== route)!;
  await bridge.dispatch({
    action: "send",
    route: second.id,
    op: op + "2",
    text: "mobile background",
  });
  await waitForEvent(op + "2", "turn");
  expect(window.mobileSelection().id).toBe(a);
  expect(store.projectThreads(workspacePath).activeThreadId).toBe(a);
  await window.activateWorkspaceThread({ workspacePath, threadId: b });
  const snapshot = await window.getConversationSnapshot({ workspacePath });
  expect(snapshot).toMatchObject({
    threadId: b,
    mobileEvents: expect.arrayContaining([
      expect.objectContaining({
        requestId: op + "2",
        event: { type: "mobileInput", threadId: b, text: "mobile background" },
      }),
      expect.objectContaining({ event: expect.objectContaining({ type: "turn", threadId: b }) }),
    ]),
  });
  finish(b);
  await waitForEvent(op + "2", "completed");
  await bridge.close();
});

it.each(["mobile", "retained"] as const)(
  "reads native children on the existing %s lane without switching the desktop, and drops a retired read",
  async (origin) => {
    const { window, store, workspacePath, ownerB, start, waitForEvent, finish, transports } =
      await setup();
    const childId = "cccccccc-cccc-4ccc-accc-cccccccccccc";
    const child = {
      id: childId,
      cwd: workspacePath,
      ephemeral: false,
      parentThreadId: b,
      source: { subAgent: { thread_spawn: { parent_thread_id: b } } },
      name: "Background child",
      status: { type: "active", activeFlags: [] },
      turns: [],
    };
    const lateRead = Promise.withResolvers<{ thread: typeof child }>();
    const reading = Promise.withResolvers<void>();
    let defer = false;
    const open = vi.mocked(openAppServer).getMockImplementation()!;
    vi.mocked(openAppServer).mockImplementation(async (options) => {
      const server = await open(options);
      let resumed: unknown;
      const request: typeof server.request = (method, params, signal) => {
        const input = params as Record<string, unknown>;
        if (method === "thread/resume") resumed = input.threadId;
        if (resumed === b && method === "thread/read" && input.includeTurns && input.threadId === b)
          return Promise.resolve({
            thread: {
              id: b,
              cwd: workspacePath,
              ephemeral: false,
              turns: [
                {
                  id: "turn-1",
                  items: [
                    {
                      id: "spawn-item",
                      type: "collabAgentToolCall",
                      tool: "spawnAgent",
                      status: "completed",
                      senderThreadId: b,
                      receiverThreadIds: [childId],
                    },
                  ],
                },
              ],
            },
          });
        if (resumed === b && method === "thread/list" && Array.isArray(input.includedThreadIds))
          return Promise.resolve({ data: [child] });
        if (resumed === b && method === "thread/read" && input.threadId === childId) {
          if (!defer) return Promise.resolve({ thread: child });
          reading.resolve();
          return lateRead.promise;
        }
        return server.request(method, params, signal);
      };
      return { ...server, request };
    });
    vi.mocked(verifyThreadPolicy).mockReset().mockResolvedValue(b);
    const bridge = chatBridge(window, store, vi.fn());
    try {
      const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
      const threads = (await bridge.dispatch({ action: "threads", route: project.id })) as {
        id: string;
        name: string;
      }[];
      const title = store.projectThreads(workspacePath).threads.find((row) => row.id === b)?.title;
      const route = threads.find((thread) => thread.name === title)!.id;
      const requestId = "phone-background-native-children";
      if (origin === "mobile") {
        await bridge.dispatch({ action: "send", route, op: requestId, text: "start B" });
      } else {
        await window.activateWorkspaceThread({ workspacePath, threadId: b });
        await window.getConversationHistory({ workspacePath });
        start({ ...ownerB, requestId });
      }
      await waitForEvent(requestId, "turn");
      if (origin === "retained") {
        await window.activateWorkspaceThread({ workspacePath, threadId: a });
        await window.getConversationHistory({ workspacePath });
      }
      expect(window.mobileSelection().id).toBe(a);
      bridge.observe({
        workspacePath,
        requestId,
        event: {
          type: "childThreadsCreated",
          threadId: b,
          turnId: "turn-1",
          childThreadIds: [childId],
        },
      });
      const read = () => bridge.dispatch({ action: "collaborators", route });
      const engines = vi.mocked(openAppServer).mock.calls.length;
      await expect(read()).resolves.toMatchObject([
        { source: "native", name: "Background child", state: "running" },
      ]);
      expect(vi.mocked(openAppServer)).toHaveBeenCalledTimes(engines);
      expect(store.projectThreads(workspacePath).activeThreadId).toBe(a);

      defer = true;
      const pending = read();
      await reading.promise;
      finish(b);
      await waitForEvent(requestId, "completed");
      await vi.waitFor(() => expect(transports.get(b)?.close).toHaveBeenCalledOnce());
      lateRead.resolve({ thread: child });
      const unknown = [{ source: "native", name: "Agent", state: "unknown" }];
      await expect(pending).resolves.toEqual(unknown);
      await expect(read()).resolves.toEqual(unknown);
      expect(vi.mocked(openAppServer)).toHaveBeenCalledTimes(engines);
      expect(window.mobileSelection().id).toBe(a);
    } finally {
      lateRead.resolve({ thread: child });
      await bridge.close();
    }
  },
);

it("records a cold mobile resume failure as rejected before sending and lets the same route continue", async () => {
  const { window, store, workspacePath, waitForEvent, events, finish, transports } = await setup();
  const open = vi.mocked(openAppServer).getMockImplementation()!;
  const fresh = "cccccccc-cccc-4ccc-accc-cccccccccccc";
  store.registerMobileThread(workspacePath, fresh, "Fresh from phone");
  const bridge = chatBridge(window, store, () => {});
  try {
    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const directory = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
      name: string;
    }[];
    const route = directory.find((row) => row.name === "Fresh from phone")!.id;
    const op = "phone-failed-cold-resume";
    const commit = vi.fn(async () => {});
    vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
      const server = await open(options);
      return {
        ...server,
        async request(method, params) {
          if (method === "thread/resume") throw Error("Cold engine failed to load configuration");
          return server.request(method, params);
        },
      };
    });
    await expect(
      bridge.dispatch({ action: "send", route, op, text: "First message" }, commit),
    ).resolves.toEqual({ status: "pending", reply: "" });
    await waitForEvent(op, "error");
    events.forEach(bridge.observe);
    expect(await bridge.dispatch({ action: "progress", route, op })).toEqual({
      status: "failed",
      reply: "",
      submissionRejected: true,
    });
    expect(commit).not.toHaveBeenCalled();
    expect(transports.has(fresh)).toBe(false);

    vi.mocked(verifyThreadPolicy).mockReset().mockResolvedValue(fresh);
    const nextOp = "phone-success-cold-resume";
    await bridge.dispatch({ action: "send", route, op: nextOp, text: "First message" }, commit);
    await waitForEvent(nextOp, "turn");
    finish(fresh);
    await waitForEvent(nextOp, "completed");
    events.forEach(bridge.observe);
    expect(await bridge.dispatch({ action: "progress", route, op: nextOp })).toEqual({
      status: "completed",
      reply: "",
      turnAccepted: true,
    });
    expect(commit).toHaveBeenCalledOnce();
    expect(window.mobileSelection().id).toBe(a);
  } finally {
    await bridge.close();
  }
});

it("restores project and local archives with the same thread ID after reopening, without changing the active project", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-archives-")));
  const project = join(root, "project");
  mkdirSync(project);
  const base = join(root, "scratch");
  const store = createThreadStore(join(root, "index"));
  store.select(project);
  store.bind(project, a);
  store.activate(project, null);
  const local = allocateScratch(base, store.registeredPaths);
  local.bind(a, "Local chat");
  local.dispose();
  const open = () =>
    createConcurrentWindowWorkspace(async () => [], { onEvent() {} }, undefined, store, base);
  let host = open();
  const set = (workspacePath: string, archived: boolean) =>
    host.setChatArchived({ workspacePath, threadId: a, archived });
  try {
    set(project, true);
    set("local-chat:", true);
    await host.close();
    host = open();
    expect(host.listArchivedChats().rows.map((row) => [row.workspacePath, row.id])).toEqual([
      ["local-chat:", a],
      [project, a],
    ]);
    expect(host.listSavedLocalChats()).toEqual([]);
    await expect(host.startLocalChat({ threadId: a })).rejects.toThrow(/归档/);
    set(project, false);
    set("local-chat:", false);
    expect(host.listArchivedChats().rows).toEqual([]);
    expect(host.getWorkspace()?.path).toBe(project);
    expect(host.listSavedLocalChats()).toMatchObject([{ id: a, title: "Local chat" }]);
    expect((await host.startLocalChat({ threadId: a })).kind).toBe("projectless");
    expect(() => set("local-chat:", true)).toThrow(/切换/);
  } finally {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  }
});
