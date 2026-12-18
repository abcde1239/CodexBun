import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  fetchProjectThreads,
  readProjectThreadHistory,
  verifySpawnedProjectThread,
} from "@host/codex/threads/projectThreads.ts";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";

import { createThreadCatalog } from "@host/workspace/threads/threadCatalog.ts";
import { createDesktopManagementTools } from "@host/workspace/resources/desktopManagementTools.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const id = (index: number) => `0198eb48-8953-7f24-9acc-${String(index).padStart(12, "0")}`;

test("queries project history only and projects eligible metadata across pages", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-thread-list-")));
  const workspace = join(root, "project");
  const sibling = join(root, "project-other");
  await Promise.all([mkdir(workspace), mkdir(sibling)]);
  const thread = (index: number, extras = {}) => ({
    id: id(index),
    cwd: workspace,
    name: null,
    preview: "First line\nPrivate second line",
    source: "cli",
    ephemeral: false,
    parentThreadId: null,
    ...extras,
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      data: [
        thread(1),
        thread(2, { cwd: sibling }),
        thread(3, { ephemeral: true }),
        thread(4, { archived: true }),
        thread(5, { parentThreadId: id(1) }),
        thread(6, { source: "appServer", originator: "codexBun" }),
      ],
      nextCursor: "next",
    })
    .mockResolvedValueOnce({
      data: [
        thread(1),
        thread(7, {
          source: "appServer",
          originator: "Codex Desktop",
          name: "Desktop title",
          updatedAt: 1_750_000_000,
          turns: ["not projected"],
        }),
        thread(8, { updatedAt: "1750000000" }),
      ],
      nextCursor: null,
    });
  const close = vi.fn(async () => {});
  vi.mocked(openAppServer).mockResolvedValue({ request, close });
  try {
    await expect(
      fetchProjectThreads(workspace, undefined, new AbortController().signal),
    ).resolves.toStrictEqual([
      { id: id(1), title: "First line" },
      { id: id(7), title: "Desktop title", updatedAt: 1_750_000_000 },
      { id: id(8), title: "First line" },
    ]);
    const query = {
      cwd: workspace,
      sourceKinds: ["cli", "vscode", "appServer"],
      archived: false,
      currentAccountOnly: true,
      sortKey: "updated_at",
      limit: 50,
    };
    expect(request.mock.calls).toEqual([
      ["thread/list", query],
      ["thread/list", { ...query, cursor: "next" }],
    ]);
    expect(close).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({
      data: [thread(1), thread(2, { cwd: sibling })],
      nextCursor: null,
    });
    await expect(
      fetchProjectThreads(workspace, undefined, new AbortController().signal, id(2)),
    ).resolves.toEqual([]);
    expect(request).toHaveBeenLastCalledWith("thread/list", {
      ...query,
      includedThreadIds: [id(2)],
    });
    expect(close).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce({
      data: [
        thread(1, { projectId: null, source: "vscode", originator: "Codex Desktop" }),
        thread(2, { projectId: "linked" }),
        thread(3, { projectId: "different" }),
        thread(4, { projectId: null, source: "vscode", originator: "codexBun" }),
      ],
      nextCursor: null,
    });
    const linked = await fetchProjectThreads(
      workspace,
      undefined,
      new AbortController().signal,
      undefined,
      undefined,
      false,
      "linked",
    );
    expect(linked.map((row) => row.id)).toEqual([id(1), id(2)]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.each([
  ["failure", "engine_discovery_failed"],
  ["limit", "engine_scan_limit"],
  ["exhausted", undefined],
] as const)(
  "management reports %s independently of the sidebar fallback",
  async (scenario, reason) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-management-scan-")));
    const project = join(root, "project");
    await mkdir(project);
    const store = createThreadStore(join(root, "catalog"));
    const workspacePath = store.select(project);
    store.registerMobileThread(workspacePath, "local-chat", "Local chat");
    const request = vi.fn(async (_method, query: { cursor?: string }) => {
      const page = query.cursor ? Number(query.cursor) : 1;
      if (scenario === "failure" && page === 2) throw new Error("engine connection lost");
      return {
        data: [
          {
            id: id(page),
            cwd: workspacePath,
            name: "Thread " + page,
            source: "cli",
            ephemeral: false,
            updatedAt: 1000 - page,
          },
        ],
        nextCursor: scenario === "exhausted" && page === 10 ? null : String(page + 1),
      };
    });
    const close = vi.fn(async () => {});
    vi.mocked(openAppServer).mockResolvedValue({ request, close });
    const signal = new AbortController().signal;
    const catalog = createThreadCatalog(() => store, undefined, signal);
    const tools = createDesktopManagementTools({
      store,
      readThreads: catalog.readManagementThreads,
      assertThreadIdle() {},
      assertProjectRemovable() {},
    });
    try {
      const management = await tools.call(
        {
          name: "list_project_threads",
          arguments: { workspacePath },
          threadId: "parent",
          turnId: "turn",
          callId: "list",
        },
        signal,
      );
      const discovered =
        scenario === "failure"
          ? []
          : Array.from({ length: 10 }, (_, index) => ({
              id: id(index + 1),
              title: "Thread " + (index + 1),
              updatedAt: 999 - index,
            }));
      const threads = [...discovered, { id: "local-chat", title: "Local chat" }];
      expect(management).toEqual({
        workspacePath,
        activeThreadId: null,
        threads,
        nextCursor: null,
        partial: !!reason,
        ...(reason ? { partialReason: reason, message: expect.any(String) } : {}),
      });
      const examined = scenario === "failure" ? 2 : 10;
      expect(request).toHaveBeenCalledTimes(examined);
      expect(close).toHaveBeenCalledOnce();
      await expect(catalog.readProjectThreads(workspacePath)).resolves.toEqual({
        activeThreadId: null,
        threads,
      });
      expect(request).toHaveBeenCalledTimes(examined * 2);
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("only revalidated project sessions are handed to the launcher without changing the route", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-thread-handoff-")));
  const main = join(root, "main");
  const other = join(root, "other");
  const unregistered = join(root, "not-enrolled");
  await Promise.all([mkdir(main), mkdir(other), mkdir(unregistered)]);
  const store = createThreadStore(join(root, "catalog"));
  const otherPath = store.select(other);
  const workspacePath = store.select(main);
  const known = (threadId: string) => ({
    id: threadId,
    cwd: workspacePath,
    name: "Synthetic session",
    source: "cli",
    ephemeral: false,
  });
  const localId = id(8);
  store.bind(workspacePath, localId, "Locally created main chat");
  const start = store.projectThreads(workspacePath);
  const launch = vi.fn(async (_id: string) => {});
  const window = createWindowWorkspace(
    async () => [],
    { onEvent() {} },
    undefined,
    store,
    undefined,
    undefined,
    launch,
  );
  const previewRequests = vi.fn().mockImplementation(async (method, params) => {
    expect(method).toBe("thread/list");
    expect(params).toMatchObject({
      archived: false,
      currentAccountOnly: true,
      includedThreadIds: [expect.any(String)],
    });
    return { data: [known(params.includedThreadIds[0])], nextCursor: null };
  });
  const close = vi.fn(async () => {});
  vi.mocked(openAppServer).mockClear().mockResolvedValue({ request: previewRequests, close });
  try {
    const open = (threadId: string, path = workspacePath) =>
      window.openInOfficialCodex({ workspacePath: path, threadId });
    await expect(open(`${id(1)}\n`)).rejects.toThrow();
    await expect(open(id(1), unregistered)).rejects.toThrow();
    expect(openAppServer).not.toHaveBeenCalled();
    await expect(open(id(1), otherPath)).rejects.toThrow(/确认此会话/u);
    expect(openAppServer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        purpose: "thread-preview",
        workspace: otherPath,
      }),
    );
    const miss = known(id(2));
    store.editProjectThread(
      workspacePath,
      miss.id,
      { kind: "archive" },
      { id: miss.id, title: miss.name },
    );
    await expect(open(miss.id)).rejects.toThrow(/已归档/u);
    previewRequests.mockResolvedValueOnce({
      data: [{ ...known(id(1)), source: "appServer", originator: "codexBun" }],
      nextCursor: null,
    });
    await expect(open(id(1))).rejects.toThrow(/确认此会话/u);
    expect(launch).not.toHaveBeenCalled();
    previewRequests.mockResolvedValueOnce({
      data: [{ ...known(localId), source: "appServer", originator: "codexBun" }],
      nextCursor: null,
    });
    await expect(open(localId)).resolves.toBeUndefined();
    launch.mockRejectedValueOnce(new Error("launcher failed"));
    await expect(open(id(3))).rejects.toThrow("launcher failed");
    expect(launch.mock.calls).toEqual([[localId], [id(3)]]);
    expect(store.projectThreads(workspacePath).activeThreadId).toBe(start.activeThreadId);
    expect(store.projectThreads(workspacePath).threads).toEqual(start.threads);
    expect(store.lastWorkspace()).toBe(workspacePath);
    expect(close).toHaveBeenCalledTimes(previewRequests.mock.calls.length);
  } finally {
    await window.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("validates a spawned child before activating it through the window route", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-child-route-")));
  const workspace = join(root, "synthetic-project");
  const other = join(root, "different-project");
  await Promise.all([mkdir(workspace), mkdir(other)]);
  const store = createThreadStore(join(root, "catalog"));
  const workspacePath = store.select(workspace);
  const parentId = id(1);
  const childId = id(2);
  store.bind(workspacePath, parentId, "Parent");
  const window = createConcurrentWindowWorkspace(
    async () => [],
    { onEvent() {} },
    undefined,
    store,
  );
  const parent = {
    id: parentId,
    cwd: workspacePath,
    ephemeral: false,
    archived: false,
    source: "appServer",
    originator: "codexBun",
    parentThreadId: null,
  };
  const child = {
    id: childId,
    cwd: workspacePath,
    ephemeral: false,
    archived: undefined as boolean | undefined,
    source: { subAgent: { thread_spawn: { parent_thread_id: parentId } } },
    parentThreadId: parentId,
  };
  const spawn = {
    type: "collabAgentToolCall",
    tool: "spawnAgent",
    status: "completed",
    id: "spawn",
    senderThreadId: parentId,
    receiverThreadIds: [childId],
  };
  let childRow: Omit<typeof child, "parentThreadId"> & { parentThreadId: string | null } = child;
  let childRead: typeof child & { attachedToThreadId?: string | null } = child;
  let directRow: typeof childRead | undefined;
  let v2Only = false;
  let parentItems: unknown[] = [spawn];
  let rootVisible = true;
  type Notification = Parameters<typeof openAppServer>[0]["onNotification"];
  let notify: Notification | undefined;
  const request = vi.fn().mockImplementation(async (method, params) => {
    if (method === "thread/list") {
      expect(params).toMatchObject({
        cwd: workspacePath,
        currentAccountOnly: true,
        archived: false,
      });
      const target = params.includedThreadIds?.[0];
      if (params.sourceKinds.includes("subAgentThreadSpawn")) {
        expect(params.includedThreadIds).toEqual([target]);
        const data =
          target !== childId
            ? []
            : v2Only
              ? params.parentThreadId === parentId && directRow
                ? [directRow]
                : []
              : [childRow];
        return { data, nextCursor: null };
      }
      return {
        data: !target || (target === parentId && rootVisible) ? [parent] : [],
        nextCursor: null,
      };
    }
    if (method === "thread/turns/list") {
      expect(params.threadId).toBe(parentId);
      return {
        data: [{ id: "parent-turn", itemsView: "full", items: parentItems, status: "completed" }],
        nextCursor: null,
      };
    }
    if (method === "thread/read") {
      const isParent = params.threadId === parentId;
      return {
        thread: {
          ...(isParent ? parent : childRead),
          turns: [
            {
              id: isParent ? "parent-turn" : "child-turn",
              status: "completed",
              items: isParent ? parentItems : [],
            },
          ],
        },
      };
    }
    if (method === "thread/resume") {
      expect(params.threadId).toBe(childId);
      return {
        thread: { ...childRead, turns: [] },
        cwd: workspacePath,
        sandbox: { type: "readOnly", networkAccess: false },
        approvalPolicy: "never",
        approvalsReviewer: "user",
        activePermissionProfile: null,
        runtimeWorkspaceRoots: [workspacePath],
      };
    }
    if (method === "turn/start") {
      expect(params.threadId).toBe(childId);
      return { turn: { id: "new-child-turn" } };
    }
    throw new Error(`Unexpected request: ${method}`);
  });
  vi.mocked(openAppServer).mockImplementation(async ({ purpose, onNotification }) => {
    if (!purpose) notify = onNotification;
    return { request, close: async () => {} };
  });
  const select = (threadId: string) => window.activateWorkspaceThread({ workspacePath, threadId });
  const history = () => window.getConversationHistory({ workspacePath });
  async function rejectChild() {
    await expect(select(childId)).rejects.toThrow();
    expect(store.projectThreads(workspacePath).activeThreadId).toBe(parentId);
  }
  try {
    await expect(history()).resolves.toMatchObject([{ threadId: parentId, turnId: "parent-turn" }]);
    childRow = { ...child, cwd: other };
    await rejectChild();
    childRow = { ...child, ephemeral: true };
    await rejectChild();
    childRow = { ...child, parentThreadId: null };
    parentItems = [{ ...spawn, tool: "sendInput" }];
    await rejectChild();
    expect(
      request.mock.calls.some(
        ([method, params]) =>
          method === "thread/read" && params.includeTurns && params.threadId === childId,
      ),
    ).toBe(false);
    parentItems = [spawn];
    rootVisible = false;
    await rejectChild();
    rootVisible = true;
    childRead = { ...child, parentThreadId: id(3) };
    await rejectChild();
    childRead = child;
    await expect(select(childId)).resolves.toMatchObject({ activeThreadId: childId });
    await expect(
      verifySpawnedProjectThread(workspacePath, undefined, new AbortController().signal, childId, [
        parentId,
      ]),
    ).rejects.toThrow("Unavailable saved child thread");
    expect(
      request.mock.calls.some(([method]) => method === "thread/resume" || method === "turn/start"),
    ).toBe(false);
    childRow = child; // The pre-existing strict send path now has its complete list receipt.
    // Even a strict ordinary row cannot turn a V2 display receipt into send authority.
    parentItems = [{ type: "subAgentActivity", id: "v2", kind: "started", agentThreadId: childId }];
    await expect(
      verifySpawnedProjectThread(workspacePath, undefined, new AbortController().signal, childId, [
        parentId,
      ]),
    ).rejects.toThrow("Unavailable saved child thread");
    // A V2 transcript requires a direct list receipt and a typed start in the full parent history.
    await expect(select(parentId)).resolves.toMatchObject({ activeThreadId: parentId });
    v2Only = true;
    const v2Spawn = parentItems[0] as { kind: string };
    childRead = { ...child, attachedToThreadId: null };
    directRow = { ...childRead, attachedToThreadId: id(3) };
    await rejectChild();
    directRow = childRead;
    parentItems = [{ ...v2Spawn, kind: "completed" }];
    await rejectChild();
    parentItems = [v2Spawn];
    rootVisible = false;
    await rejectChild();
    rootVisible = true;
    await expect(select(childId)).resolves.toMatchObject({ activeThreadId: childId });
    await expect(history()).resolves.toMatchObject([{ threadId: childId, turnId: "child-turn" }]);
    expect(request).toHaveBeenCalledWith(
      "thread/list",
      expect.objectContaining({
        parentThreadId: parentId,
        includedThreadIds: [childId],
        currentAccountOnly: true,
      }),
    );
    expect(
      request.mock.calls.some(([method]) => method === "thread/resume" || method === "turn/start"),
    ).toBe(false);
    v2Only = false;
    parentItems = [spawn];
    await expect(history()).resolves.toMatchObject([{ threadId: childId, turnId: "child-turn" }]);
    await expect(window.listWorkspaceThreads({ workspacePath })).resolves.toMatchObject({
      activeThreadId: childId,
      threads: [{ id: parentId, title: "Parent" }],
    });
    await expect(select(parentId)).resolves.toMatchObject({ activeThreadId: parentId });
    await expect(history()).resolves.toMatchObject([{ threadId: parentId }]);
    await expect(select(childId)).resolves.toMatchObject({ activeThreadId: childId });
    await history();
    const send = (expectedThreadId: string) =>
      window.submitMessage({
        workspacePath,
        requestId: "child-request",
        text: "Synthetic child prompt",
        expectedThreadId,
      });
    expect(() => send(parentId)).toThrow();
    send(childId);
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "turn/start",
        expect.objectContaining({ threadId: childId }),
      ),
    );
    notify?.({
      method: "turn/completed",
      params: {
        threadId: childId,
        turn: { id: "new-child-turn", status: "completed" },
      },
    });
  } finally {
    await window.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a registered empty chat can open before discovery indexes it; populated history still requires archive verification", async () => {
  const cwd = await realpath(".");
  const observe = vi.fn();
  const thread = {
    id: id(1),
    cwd,
    ephemeral: false,
    model: "chat-model",
    reasoningEffort: "high",
    turns: [] as object[],
  };
  const request = vi.fn(async (method: string) =>
    method === "thread/read" ? { thread } : { data: [] },
  );
  vi.mocked(openAppServer).mockResolvedValue({ request, close: async () => {} });
  const history = () =>
    readProjectThreadHistory(
      cwd,
      undefined,
      new AbortController().signal,
      thread.id,
      true,
      [],
      undefined,
      observe,
    );
  expect(await history()).toEqual([]);
  expect(observe).toHaveBeenCalledWith({ model: "chat-model", effort: "high" });
  thread.turns.push({ id: "existing" });
  await expect(history()).rejects.toThrow("Unavailable saved thread");
});

test("unloaded history keeps a synthetic interrupted tail unknown without a terminal receipt", async () => {
  const cwd = await realpath(".");
  const turns = [
    { id: "old", status: "interrupted", durationMs: 0, items: [] },
    { id: "tail", status: "interrupted", items: [] },
  ];
  const request = vi.fn(async () => ({
    thread: {
      id: id(1),
      cwd,
      ephemeral: false,
      archived: false,
      status: { type: "notLoaded" },
      turns,
    },
  }));
  vi.mocked(openAppServer).mockResolvedValue({ request, close: async () => {} });
  const result = await readProjectThreadHistory(
    cwd,
    undefined,
    new AbortController().signal,
    id(1),
    true,
  );
  expect(result.map((turn) => turn.status)).toEqual(["interrupted", "unknown"]);
  expect(request).toHaveBeenCalledExactlyOnceWith("thread/read", {
    threadId: id(1),
    includeTurns: true,
  });
});

test("session search verifies a shared thread before and after reading and follows project sharing changes", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-session-search-")));
  const project = join(root, "project");
  await mkdir(project);
  const store = createThreadStore(join(root, "catalog"));
  const workspacePath = store.select(project);
  store.linkCodexProject(
    workspacePath,
    "Project",
    [],
    { projectId: "linked", shareThreads: true },
    false,
  );
  store.registerMobileThread(workspacePath, id(4), "needle in local title");
  const saved = (index: number, projectId = "linked") => ({
    id: id(index),
    cwd: workspacePath,
    source: "cli",
    projectId,
    name: `Thread ${index}`,
    updatedAt: 100 - index,
    ephemeral: false,
    archived: false,
    parentThreadId: null,
  });
  let revoked = false;
  const request = vi.fn(
    async (method: string, params: { includedThreadIds?: string[]; threadId?: string }) => {
      if (method === "thread/list") {
        expect(params).toMatchObject({
          cwd: workspacePath,
          currentAccountOnly: true,
          archived: false,
        });
        const exact = params.includedThreadIds?.[0];
        if (!exact) return { data: [saved(1), saved(2), saved(3, "different")], nextCursor: null };
        return { data: exact === id(1) ? [saved(1)] : revoked ? [] : [saved(2)], nextCursor: null };
      }
      expect(method).toBe("thread/read");
      expect(params).toMatchObject({ includeTurns: true });
      const index = params.threadId === id(1) ? 1 : 2;
      if (index === 2) revoked = true;
      return {
        thread: {
          ...saved(index),
          turns: [
            {
              id: `turn-${index}`,
              status: "completed",
              items: [
                {
                  type: "userMessage",
                  id: `item-${index}`,
                  content: [{ type: "text", text: "needle in a user message" }],
                },
              ],
            },
          ],
        },
      };
    },
  );
  const close = vi.fn(async () => {});
  vi.mocked(openAppServer).mockClear().mockResolvedValue({ request, close });
  const signal = new AbortController().signal;
  const catalog = createThreadCatalog(() => store, undefined, signal);
  const tools = createDesktopManagementTools({
    store,
    readThreads: catalog.readManagementThreads,
    assertThreadIdle() {},
    assertProjectRemovable() {},
  });
  const call = () =>
    tools.call(
      {
        name: "session_search",
        arguments: { workspacePath, query: "needle" },
        threadId: id(99),
        turnId: "turn",
        callId: "search",
      },
      signal,
    );
  try {
    await expect(call()).resolves.toMatchObject({
      matches: [
        { threadId: id(1), turnId: "turn-1", source: "user" },
        { threadId: id(4), source: "title" },
      ],
      nextCursor: null,
      partial: true,
      partialReasons: ["history_unavailable"],
    });
    expect(
      request.mock.calls
        .filter(([method]) => method === "thread/read")
        .map(([, params]) => params.threadId),
    ).toEqual([id(1), id(2)]);
    expect(
      request.mock.calls.filter(
        ([method, params]) => method === "thread/list" && params.includedThreadIds?.[0] === id(2),
      ),
    ).toHaveLength(2);
    expect(openAppServer).toHaveBeenCalledTimes(3);
    expect(close).toHaveBeenCalledTimes(3);
    store.linkCodexProject(
      workspacePath,
      "Project",
      [],
      { projectId: "linked", shareThreads: false },
      false,
    );
    await expect(call()).resolves.toMatchObject({
      matches: [{ threadId: id(4), source: "title" }],
      partial: false,
    });
    expect(openAppServer).toHaveBeenCalledTimes(3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
