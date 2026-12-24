import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import {
  inspectChildTasks,
  interruptChildTask,
  inspectSavedChildTasks,
} from "@host/codex/threads/childThreadStatus.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createResourceCommands } from "@host/workspace/resources/resourceCommands.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const workspace = realpathSync(".");
const parentThreadId = "019a0000-0000-7000-8000-000000000001";
const childThreadId = "019a0000-0000-7000-8000-000000000002";
const stranger = "019a0000-0000-7000-8000-000000000003";
const pair = { workspace, parentThreadId, childThreadId };
const spawn = {
  id: "spawn-item",
  type: "collabAgentToolCall",
  tool: "spawnAgent",
  status: "completed",
  senderThreadId: parentThreadId,
  receiverThreadIds: [childThreadId],
};
const wait = { ...spawn, id: "wait-item", tool: "wait" };
const child = {
  id: childThreadId,
  cwd: workspace,
  ephemeral: false,
  parentThreadId,
  source: { subAgent: { thread_spawn: { parent_thread_id: parentThreadId } } },
};
const parent = {
  id: parentThreadId,
  cwd: workspace,
  ephemeral: false,
  turns: [{ id: "parent-turn", items: [spawn, wait] }],
};

type ThreadReceipt = NonNullable<NonNullable<Packet["result"]>["thread"]> & Record<string, unknown>;
function probe({
  parentRead = parent,
  rows = [child],
  directParent = false,
  childRead = { ...child, status: { type: "active", activeFlags: [] } },
}: {
  parentRead?: ThreadReceipt;
  rows?: unknown[];
  directParent?: boolean;
  childRead?: ThreadReceipt;
} = {}) {
  const request = vi.fn(
    async (method: string, params: object, _signal?: AbortSignal): Promise<Packet["result"]> => {
      if (method === "thread/list") {
        expect(params).toEqual({
          cwd: workspace,
          sourceKinds: ["subAgentThreadSpawn"],
          archived: false,
          currentAccountOnly: true,
          includedThreadIds: [childThreadId],
          limit: 1,
          ...(directParent ? { parentThreadId } : {}),
        });
        return { data: rows };
      }
      if (method === "thread/read" && "threadId" in params) {
        expect(params).toHaveProperty("includeTurns", true);
        if (params.threadId === parentThreadId) return { thread: parentRead };
        if (params.threadId === childThreadId) return { thread: childRead };
      }
      throw new Error(`Unexpected request ${method}`);
    },
  );
  return { request, close: vi.fn(async () => {}) };
}
const activeSignal = () => new AbortController().signal;
const liveTasks = (server: ReturnType<typeof probe>, live = true, signal = activeSignal()) =>
  inspectChildTasks(server.request, workspace, parentThreadId, [childThreadId], signal, live);
const savedTasks = () =>
  inspectSavedChildTasks(workspace, undefined, parentThreadId, [childThreadId], activeSignal());

function methods(server: ReturnType<typeof probe>) {
  return server.request.mock.calls.map(([method]) => method);
}

test("a completed wait does not settle a child that its original App Server reports as active", async () => {
  const server = probe({
    childRead: {
      ...child,
      status: { type: "active", activeFlags: ["waitingOnApproval"] },
      turns: [{ id: "child-turn", status: "inProgress" }],
    },
  });
  await expect(liveTasks(server)).resolves.toMatchObject([{ state: "running" }]);
  expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
  expect(openAppServer).not.toHaveBeenCalled();
});

test.each([
  { status: "completed", completedAt: 42, expected: "completed" },
  { status: "interrupted", durationMs: 0, expected: "interrupted" },
  { status: "failed", durationMs: 327, expected: "failed" },
  { status: "completed", expected: "unknown" },
  { status: "failed", expected: "unknown" },
  { status: "interrupted", expected: "unknown" },
  { status: "completed", durationMs: -1, completedAt: "42", expected: "unknown" },
  { status: "inProgress", expected: "unknown" },
])(
  "after disconnect: classify the newest recorded child turn ($status, $expected)",
  async ({ expected, ...turn }) => {
    const server = probe({
      childRead: {
        ...child,
        status: { type: "notLoaded" },
        turns: [
          { id: "old", status: "completed", completedAt: 20 },
          { id: "new", ...turn },
        ],
      },
    });
    vi.mocked(openAppServer).mockResolvedValueOnce(server);
    await expect(savedTasks()).resolves.toMatchObject([{ id: childThreadId, state: expected }]);
    expect(openAppServer).toHaveBeenCalledWith(
      expect.objectContaining({ purpose: "thread-history" }),
    );
    expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
    expect(server.close).toHaveBeenCalledOnce();
  },
);

test("accepts the pinned V1 explicit-null list projection only with independent corroboration", async () => {
  const rows = [{ ...child, parentThreadId: null }];
  const live = probe({
    rows,
    childRead: {
      ...child,
      status: { type: "active", activeFlags: [] },
      turns: [{ id: "current-turn", status: "inProgress" }],
    },
  });
  await expect(liveTasks(live)).resolves.toMatchObject([{ state: "running" }]);
  expect(methods(live)).toEqual(["thread/read", "thread/list", "thread/read"]);

  const detached = probe({
    rows,
    childRead: {
      ...child,
      status: { type: "notLoaded" },
      turns: [{ id: "current-turn", status: "completed", completedAt: 42 }],
    },
  });
  vi.mocked(openAppServer).mockResolvedValueOnce(detached);
  await expect(savedTasks()).resolves.toMatchObject([{ state: "completed" }]);
  expect(methods(detached)).toEqual(["thread/read", "thread/list", "thread/read"]);
});

test.each([
  { parentThreadId: undefined },
  { parentThreadId: stranger },
  { parentThreadId: "" },
  { parentThreadId: null, source: undefined },
  { parentThreadId: null, source: { subAgent: { thread_spawn: { parent_thread_id: stranger } } } },
])("rejects missing or contradictory parent evidence in the exact list row (%j)", async (patch) => {
  const server = probe({ rows: [{ ...child, ...patch }] });
  await expect(liveTasks(server)).resolves.toEqual([]);
  expect(methods(server)).toEqual(["thread/read", "thread/list"]);
});

test.each([null, stranger])(
  "does not relax the independent child read's parent check (%s)",
  async (parentThreadId) => {
    const server = probe({
      rows: [{ ...child, parentThreadId: null }],
      childRead: {
        ...child,
        parentThreadId,
        status: { type: "active", activeFlags: [] },
        turns: [{ id: "current-turn", status: "inProgress" }],
      },
    });
    await expect(liveTasks(server)).resolves.toEqual([]);
    expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
  },
);

test("never uses detached active status as evidence of ongoing work", async () => {
  const server = probe({
    childRead: { ...child, status: { type: "active", activeFlags: [] }, turns: [] },
  });
  vi.mocked(openAppServer).mockResolvedValueOnce(server);
  await expect(savedTasks()).resolves.toMatchObject([{ state: "unknown" }]);
});

test.each([
  { ...spawn, tool: "wait" },
  { ...spawn, tool: "sendInput" },
  { ...spawn, status: "inProgress" },
  { ...spawn, status: "failed" },
  { ...spawn, senderThreadId: stranger },
  { ...spawn, receiverThreadIds: [stranger] },
])(
  "rejects an unconfirmed relationship before requesting any child data ($tool / $status)",
  async (item) => {
    const server = probe({ parentRead: { ...parent, turns: [{ id: "turn", items: [item] }] } });
    await expect(liveTasks(server)).resolves.toEqual([]);
    expect(methods(server)).toEqual(["thread/read"]);
  },
);

test("a missing account-scoped child row and a contradictory read cannot validate a status", async () => {
  const missing = probe({ rows: [] });
  await expect(liveTasks(missing)).resolves.toEqual([]);
  expect(methods(missing)).toEqual(["thread/read", "thread/list"]);
  const mismatch = probe({ childRead: { ...child, parentThreadId: stranger, turns: [] } });
  await expect(liveTasks(mismatch)).resolves.toEqual([]);
});

test.each([{ cwd: tmpdir() }, { ephemeral: true }, { archived: true }, { source: "appServer" }])(
  "never loads a child if its discovery receipt forfeits scope (%j)",
  async (patch) => {
    const server = probe({ rows: [{ ...child, ...patch }] });
    await expect(liveTasks(server)).resolves.toEqual([]);
    expect(methods(server)).toEqual(["thread/read", "thread/list"]);
  },
);

test("cancellation bounds a stuck live read without dispatching or opening another server", async () => {
  const owner = new AbortController();
  const server = probe();
  const receipt = Promise.withResolvers<Packet["result"]>();
  server.request.mockReturnValueOnce(receipt.promise);
  const reading = liveTasks(server, true, owner.signal);
  expect(server.request).toHaveBeenCalledWith("thread/read", expect.anything(), owner.signal);
  owner.abort();
  await expect(reading).rejects.toMatchObject({ name: "AbortError" });
  receipt.resolve({ thread: parent });
  expect(methods(server)).toEqual(["thread/read"]);
  expect(openAppServer).not.toHaveBeenCalled();
});

test("workspace gateway asserts current project and current parent before any App Server read", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "codexbun-child-status-"));
  const index = createThreadStore(join(tmp, "store"));
  index.select(workspace);
  index.bind(workspace, parentThreadId);
  const window = createWindowWorkspace(async () => [], { onEvent() {} }, undefined, index);
  try {
    const input = { workspacePath: workspace, parentThreadId, childThreadId };
    const batch = { workspacePath: workspace, parentThreadId, childIds: [childThreadId] };
    await expect(window.getChildTasks({ ...batch, workspacePath: tmp })).rejects.toThrow(
      /项目已切换/u,
    );
    await expect(window.getChildTasks({ ...batch, parentThreadId: stranger })).rejects.toThrow(
      /父会话已切换/u,
    );
    await expect(window.getChildTasks({ ...batch, childIds: ["fake child"] })).rejects.toThrow(
      /子会话标识无效/u,
    );
    expect(openAppServer).not.toHaveBeenCalled();
    const server = probe({
      childRead: {
        ...child,
        status: { type: "notLoaded" },
        turns: [{ id: "new", durationMs: 0, status: "failed" }],
      },
    });
    await expect(window.stopChildTask({ ...input, expectedTurnId: "new" })).resolves.toBe(false);
    vi.mocked(openAppServer).mockResolvedValueOnce(server);
    await expect(window.getChildTasks(batch)).resolves.toMatchObject({
      live: false,
      tasks: [{ id: childThreadId, state: "failed" }],
    });
    expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
    expect(methods(server)).not.toContain("turn/interrupt");
  } finally {
    await window.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test.each(["saved gains live", "live retires"] as const)(
  "rejects a late child snapshot on the same parent when %s",
  async (transition) => {
    const tmp = mkdtempSync(join(tmpdir(), "codexbun-child-lease-"));
    const index = createThreadStore(join(tmp, "store"));
    index.select(workspace);
    index.bind(workspace, parentThreadId);
    const runtime = createWorkspaceRuntime(async () => [], { onEvent() {} }, undefined, index);
    const resources = createResourceCommands(runtime);
    const server = probe({
      childRead: {
        ...child,
        status: { type: "active", activeFlags: [] },
        turns: [{ id: "child-turn", status: "inProgress" }],
      },
    });
    const started = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<Packet["result"]>();
    server.request.mockImplementationOnce(() => {
      started.resolve();
      return receipt.promise;
    });
    const live = {
      threadId: parentThreadId,
      isDisconnected: () => false,
      inspectChildTasks: (ids: string[], signal: AbortSignal) =>
        inspectChildTasks(server.request, workspace, parentThreadId, ids, signal, true),
    } as NonNullable<typeof runtime.state.session>;
    const request = { workspacePath: workspace, parentThreadId, childIds: [childThreadId] };
    try {
      if (transition === "saved gains live") vi.mocked(openAppServer).mockResolvedValueOnce(server);
      else runtime.state.session = live;
      const reading = resources.getChildTasks(request);
      await started.promise;
      if (transition === "saved gains live") runtime.state.session = live;
      else runtime.retired.add(live);
      receipt.resolve({ thread: parent });
      await expect(reading).rejects.toThrow(/会话连接已切换/u);
      expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
    } finally {
      await runtime.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  },
);

test("snapshot generations span review, ordinary and archived-only batches without crossing leases", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "codexbun-child-generation-"));
  const index = createThreadStore(join(tmp, "store"));
  index.select(workspace);
  index.bind(workspace, parentThreadId);
  index.archiveThreads(workspace, [{ id: stranger, title: "Archived child" }]);
  const runtime = createWorkspaceRuntime(async () => [], { onEvent() {} }, undefined, index);
  const resources = createResourceCommands(runtime);
  const request = { workspacePath: workspace, parentThreadId, childIds: [childThreadId] };
  const archived = { ...request, childIds: [stranger] };
  const review = { id: "012345ab-1111-4111-8111-112222222225", count: 2 };
  type Session = NonNullable<typeof runtime.state.session>;
  const inspect = vi.fn<NonNullable<Session["inspectChildTasks"]>>(async () => []);
  const live = {
    threadId: parentThreadId,
    inspectChildTasks: (ids: string[], signal: AbortSignal) => inspect(ids, signal),
  } as Session;
  try {
    vi.mocked(openAppServer).mockResolvedValueOnce(probe());
    const saved = await resources.getChildTasks(request);
    expect(saved).toMatchObject({ generation: expect.any(String), live: false });
    await expect(resources.getChildTasks(archived)).resolves.toMatchObject({
      generation: saved.generation,
      tasks: [],
    });
    runtime.state.session = live;
    const first = await resources.getChildTasks({ ...request, review: { ...review, index: 0 } });
    expect(first).toMatchObject({ generation: expect.any(String), live: true });
    expect(first.generation).not.toBe(saved.generation);
    await expect(
      resources.getChildTasks({ ...archived, review: { ...review, index: 1 } }),
    ).resolves.toMatchObject({ generation: first.generation, overlaps: [], tasks: [] });
    await expect(resources.getChildTasks(request)).resolves.toMatchObject({
      generation: first.generation,
    });
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(openAppServer).toHaveBeenCalledOnce();

    const mobile = new AbortController();
    const desktop = new AbortController();
    runtime.state.childStatusRead = desktop;
    await expect(resources.readMobileChildren(request, mobile.signal)).resolves.toEqual([]);
    expect(runtime.state.childStatusRead).toBe(desktop);
    expect(desktop.signal.aborted).toBe(false);
    const late = resources.readMobileChildren(request, mobile.signal);
    const replacement = { ...live };
    runtime.state.session = replacement;
    await expect(late).rejects.toThrow(/会话连接已切换/u);
    const replaced = await resources.getChildTasks(archived);
    runtime.retired.add(replacement);
    const retired = await resources.getChildTasks(archived);
    runtime.state.current = { ...runtime.selectedProject(workspace) };
    const newOwner = await resources.getChildTasks(archived);
    const generations = [saved, first, replaced, retired, newOwner].map(
      ({ generation }) => generation,
    );
    for (const generation of generations) expect(generation).toEqual(expect.any(String));
    expect(new Set(generations).size).toBe(generations.length);
    expect(openAppServer).toHaveBeenCalledOnce();
  } finally {
    await runtime.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

const v2Spawn = {
  type: "subAgentActivity",
  id: "v2-spawn",
  kind: "started",
  agentThreadId: childThreadId,
};
const v2Child = { ...child, attachedToThreadId: null };
const v2Parent = (item: Record<string, unknown>) => ({
  ...parent,
  turns: [{ id: "parent-turn", itemsView: "full", items: [item, wait] }],
});

test.each([
  {
    live: true,
    runtime: { type: "active", activeFlags: [] },
    turn: { status: "inProgress" },
    expected: "running",
  },
  {
    live: false,
    runtime: { type: "active", activeFlags: [] },
    turn: { status: "inProgress" },
    expected: "unknown",
  },
  {
    live: false,
    runtime: { type: "notLoaded" },
    turn: { status: "completed", durationMs: 0 },
    expected: "completed",
  },
  {
    live: false,
    runtime: { type: "notLoaded" },
    turn: { status: "interrupted", completedAt: null },
    expected: "unknown",
  },
])(
  "V2 uses only an exact direct-parent check and retains status rules ($expected)",
  async ({ live, runtime, turn, expected }) => {
    const server = probe({
      parentRead: v2Parent(v2Spawn),
      directParent: true,
      rows: [v2Child],
      childRead: { ...v2Child, status: runtime, turns: [{ id: "child-turn", ...turn }] },
    });
    await expect(liveTasks(server, live)).resolves.toMatchObject([{ state: expected }]);
    expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
  },
);

test.each([
  { kind: "completed" },
  { id: " " },
  { agentThreadId: stranger },
  { agentThreadId: parentThreadId },
])("does not treat a non-creation V2 activity as a parent receipt (%j)", async (patch) => {
  const server = probe({ parentRead: v2Parent({ ...v2Spawn, ...patch }) });
  await expect(liveTasks(server)).resolves.toEqual([]);
  expect(methods(server)).toEqual(["thread/read"]);
});

test.each(
  [
    [],
    [{ ...v2Child, id: stranger }],
    [{ ...v2Child, parentThreadId: null }],
    [{ ...v2Child, parentThreadId: stranger }],
    [{ ...v2Child, source: { subAgent: { thread_spawn: { parent_thread_id: stranger } } } }],
    [{ ...v2Child, source: "appServer" }],
    [{ ...v2Child, attachedToThreadId: parentThreadId }],
    [{ ...v2Child, cwd: tmpdir() }],
    [{ ...v2Child, archived: true }],
    [{ ...v2Child, ephemeral: true }],
  ].map((rows) => ({ rows })),
)("requires an in-scope direct V2 list row before reading the child ($rows)", async ({ rows }) => {
  const server = probe({ parentRead: v2Parent(v2Spawn), directParent: true, rows });
  await expect(liveTasks(server)).resolves.toEqual([]);
  expect(methods(server)).toEqual(["thread/read", "thread/list"]);
});

test.each([
  { id: stranger },
  { cwd: tmpdir() },
  { ephemeral: true },
  { archived: true },
  { parentThreadId: null },
  { parentThreadId: stranger },
  { source: "appServer" },
  { attachedToThreadId: parentThreadId },
])("independently verifies the exact V2 child read (%j)", async (patch) => {
  const server = probe({
    parentRead: v2Parent(v2Spawn),
    directParent: true,
    rows: [v2Child],
    childRead: {
      ...v2Child,
      status: { type: "notLoaded" },
      turns: [{ id: "child-turn", status: "completed", durationMs: 1 }],
      ...patch,
    },
  });
  vi.mocked(openAppServer).mockResolvedValueOnce(server);
  await expect(savedTasks()).resolves.toEqual([]);
  expect(methods(server)).toEqual(["thread/read", "thread/list", "thread/read"]);
});

test("projects a verified spawn task and interrupts only its still-current child turn", async () => {
  const server = probe({
    parentRead: {
      ...parent,
      turns: [
        {
          id: "pt",
          items: [
            { ...spawn, prompt: "Check file names", agentsStates: { private: "not for display" } },
          ],
        },
      ],
    },
    childRead: {
      ...child,
      agentNickname: "Scout",
      preview: "internal preview",
      status: { type: "active", activeFlags: [] },
      turns: [{ id: "ct", status: "inProgress" }],
    },
  });
  const signal = activeSignal();
  const tasks = await inspectChildTasks(
    server.request,
    workspace,
    parentThreadId,
    [childThreadId],
    signal,
    true,
  );
  expect(tasks).toEqual([
    {
      id: childThreadId,
      name: "Scout",
      task: "Check file names",
      state: "running",
      activeTurnId: "ct",
      preview: undefined,
      effects: { coverage: "unavailable", files: 0, tools: 0 },
    },
  ]);
  expect(
    await inspectChildTasks(
      server.request,
      workspace,
      parentThreadId,
      [parentThreadId],
      signal,
      true,
    ),
  ).toEqual([]);
  const interrupt = vi.fn(async (_params: object, _signal?: AbortSignal) => ({}));
  const request = (method: string, params: object, signal?: AbortSignal) =>
    method === "turn/interrupt"
      ? interrupt(params, signal)
      : server.request(method, params, signal);
  const selected = vi.fn();
  expect(await interruptChildTask(request, pair, "old", signal, selected)).toBe(false);
  await expect(
    interruptChildTask(request, pair, "ct", signal, () => {
      throw Error("selection changed");
    }),
  ).rejects.toThrow("selection changed");
  expect(interrupt).not.toHaveBeenCalled();
  expect(await interruptChildTask(request, pair, "ct", signal, selected)).toBe(true);
  expect(interrupt.mock.calls).toEqual([[{ threadId: childThreadId, turnId: "ct" }, signal]]);
  expect(selected).toHaveBeenCalledOnce();
});

test.each(["read", "list"] as const)(
  "a V1 child explicitly attached only in the %s receipt can be displayed but not interrupted",
  async (receipt) => {
    const attachment = { attachedToThreadId: parentThreadId };
    const server = probe({
      rows: [receipt === "list" ? { ...child, ...attachment } : child],
      childRead: {
        ...child,
        ...(receipt === "read" && attachment),
        status: { type: "active", activeFlags: [] },
        turns: [{ id: "child-turn", status: "inProgress" }],
      },
    });
    const tasks = await liveTasks(server);
    expect(tasks).toMatchObject([{ id: childThreadId, state: "running" }]);
    await expect(
      interruptChildTask(server.request, pair, "child-turn", activeSignal(), vi.fn()),
    ).resolves.toBe(false);
    expect(methods(server)).not.toContain("turn/interrupt");
    expect(tasks[0].activeTurnId).toBeUndefined();
  },
);

test("getChildTasks reports results and same-path writes across separate verified batches", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "codexbun-child-review-"));
  const index = createThreadStore(join(tmp, "store"));
  index.select(workspace);
  index.bind(workspace, parentThreadId);
  const runtime = createWorkspaceRuntime(async () => [], { onEvent() {} }, undefined, index);
  const window = createResourceCommands(runtime);
  const first = v2Child;
  const second = { ...v2Child, id: stranger };
  const write = (id: string, path: string, move_path: string | null = null) => ({
    id,
    type: "fileChange",
    status: "completed",
    changes: [{ path, diff: "private-diff", kind: { type: "update", move_path } }],
  });
  const parentRead = {
    ...parent,
    turns: [
      {
        id: "parent-turn",
        items: [v2Spawn, write("parent-write", "parent-only.txt")],
      },
      {
        id: "later-parent-turn",
        items: [
          { ...v2Spawn, id: "other-spawn", agentThreadId: stranger },
          { ...wait, id: "follow-up", tool: "sendInput" },
        ],
      },
    ],
  };
  const makeServer = (
    owner: typeof first,
    items: unknown[],
    parentSnapshot: ThreadReceipt = parentRead,
  ) => ({
    close: vi.fn(async () => {}),
    request: vi.fn(async (method: string, params: object): Promise<Packet["result"]> => {
      if (method === "thread/list") {
        expect(params).toMatchObject({ includedThreadIds: [owner.id], parentThreadId });
        return { data: [owner] };
      }
      if (method === "thread/read" && "threadId" in params) {
        if (params.threadId === parentThreadId) return { thread: parentSnapshot };
        if (params.threadId === owner.id)
          return {
            thread: {
              ...owner,
              status: { type: "notLoaded" },
              turns: [
                {
                  id: "initial-child-turn",
                  durationMs: 0,
                  status: "completed",
                  items: [
                    {
                      id: "first-answer",
                      type: "agentMessage",
                      phase: "final_answer",
                      text: "Original child result.",
                    },
                  ],
                },
                { id: "latest-child-turn", durationMs: 0, status: "completed", items },
              ],
            },
          };
      }
      throw new Error("Unexpected read");
    }),
  });
  const firstServer = makeServer(first, [
    write("rename", "before.txt", "shared.txt"),
    write("parent-overlap", "parent-only.txt"),
    {
      id: "tool",
      type: "mcpToolCall",
      status: "completed",
      result: { content: [{ text: "private-tool-output" }] },
    },
    { id: "comment", type: "agentMessage", phase: "commentary", text: "private-commentary" },
    { id: "reply", type: "agentMessage", phase: "final_answer", text: "Verified child result." },
  ]);
  const secondServer = makeServer(second, [
    write("shared", join(workspace, "shared.txt")),
    {
      id: "hidden",
      type: "agentMessage",
      phase: "final_answer",
      text: "private-moderated",
      moderation: { moderated: true },
    },
  ]);
  const request = { workspacePath: workspace, parentThreadId };
  const review = { id: "012345ab-1111-4111-8111-112222222222", count: 2 };
  try {
    vi.mocked(openAppServer).mockResolvedValueOnce(firstServer).mockResolvedValueOnce(secondServer);
    const before = await window.getChildTasks({
      ...request,
      childIds: [first.id],
      review: { ...review, index: 0 },
    });
    expect(before.overlaps).toBeUndefined();
    expect(before.tasks).toMatchObject([
      {
        id: first.id,
        effects: { coverage: "complete", files: 3, tools: 1 },
        result: { text: "Verified child result.", truncated: false },
      },
    ]);
    const after = await window.getChildTasks({
      ...request,
      childIds: [second.id],
      review: { ...review, index: 1 },
    });
    expect(after.overlaps).toEqual([
      { childId: first.id, paths: 2 },
      { childId: second.id, paths: 1 },
    ]);
    expect(after.tasks[0].result).toBeUndefined();
    const payload = JSON.stringify([before, after]);
    expect(payload).not.toMatch(
      /private-|shared\.txt|parent-only\.txt|before\.txt|child-turn|Original child result/,
    );
    expect(firstServer.request.mock.calls.map(([method]) => method)).toEqual([
      "thread/read",
      "thread/list",
      "thread/read",
    ]);
    expect(secondServer.request.mock.calls.map(([method]) => method)).toEqual([
      "thread/read",
      "thread/list",
      "thread/read",
    ]);

    vi.mocked(openAppServer).mockResolvedValueOnce(firstServer);
    const single = await window.getChildTasks({ ...request, childIds: [first.id] });
    expect(single.overlaps).toEqual([{ childId: first.id, paths: 1 }]);

    // The first child has written shared.txt. Only a later parent snapshot adds
    // that path to the same parent turn, and the later batch's child has no writes.
    const zeroWrites = makeServer(second, [], {
      ...parentRead,
      turns: [
        {
          ...parentRead.turns[0],
          items: [...parentRead.turns[0].items, write("parent-late", "shared.txt")],
        },
        parentRead.turns[1],
      ],
    });
    vi.mocked(openAppServer).mockResolvedValueOnce(firstServer).mockResolvedValueOnce(zeroWrites);
    const mergedReview = { ...review, id: "012345ab-1111-4111-8111-112222222223" };
    await window.getChildTasks({
      ...request,
      childIds: [first.id],
      review: { ...mergedReview, index: 0 },
    });
    const merged = await window.getChildTasks({
      ...request,
      childIds: [second.id],
      review: { ...mergedReview, index: 1 },
    });
    expect(merged.tasks[0].effects).toEqual({ coverage: "complete", files: 0, tools: 0 });
    expect(merged.overlaps).toEqual([{ childId: first.id, paths: 2 }]);

    // Replay immediately, on the same lease, so generation mismatch cannot
    // hide a review that was not consumed by its successful final batch.
    vi.mocked(openAppServer).mockResolvedValueOnce(secondServer);
    await expect(
      window.getChildTasks({
        ...request,
        childIds: [second.id],
        review: { ...mergedReview, index: 1 },
      }),
    ).rejects.toThrow(/子会话查阅已失效/u);

    // A connection change *between* batches must also invalidate the refresh:
    // the renderer holds the first snapshot until the final request succeeds.
    vi.mocked(openAppServer).mockResolvedValueOnce(firstServer);
    const mixedReview = { ...review, id: "012345ab-1111-4111-8111-112222222224" };
    await window.getChildTasks({
      ...request,
      childIds: [first.id],
      review: { ...mixedReview, index: 0 },
    });
    runtime.state.session = {
      threadId: parentThreadId,
      inspectChildTasks: (ids: string[], signal: AbortSignal) =>
        inspectChildTasks(secondServer.request, workspace, parentThreadId, ids, signal, true),
    } as NonNullable<typeof runtime.state.session>;
    await expect(
      window.getChildTasks({
        ...request,
        childIds: [second.id],
        review: { ...mixedReview, index: 1 },
      }),
    ).rejects.toThrow(/子会话查阅已失效/u);
  } finally {
    await runtime.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("duplicate child turn IDs cannot establish results, effects or an interrupt target", async () => {
  const duplicate = "duplicated-child-turn";
  const previous = { id: duplicate, status: "completed", durationMs: 1, items: [] };
  const middle = Array.from({ length: 13 }, (_, i) => ({
    id: `clean-${i}`,
    status: "completed",
    durationMs: 1,
    items: [],
  }));
  const items = [
    { type: "agentMessage", id: "reply", phase: "final_answer", text: "Ambiguous reply" },
    {
      type: "fileChange",
      id: "write",
      status: "completed",
      changes: [{ path: "ambiguous.txt", diff: "private", kind: { type: "add" } }],
    },
    { type: "commandExecution", id: "tool", status: "completed" },
  ];
  const recorded = probe({
    childRead: {
      ...child,
      status: { type: "notLoaded" },
      turns: [previous, ...middle, { id: duplicate, status: "completed", durationMs: 1, items }],
    },
  });
  const [task] = await liveTasks(recorded, false);
  expect(task.state).toBe("unknown");
  expect(task.result).toBeUndefined();
  expect(task.effects).toEqual({ coverage: "partial", files: 0, tools: 0 });

  const active = probe({
    childRead: {
      ...child,
      status: { type: "active", activeFlags: [] },
      turns: [previous, ...middle, { id: duplicate, status: "inProgress", items }],
    },
  });
  const [running] = await liveTasks(active);
  expect(running.state).toBe("running"); // live runtime, not proof of which turn is active
  expect(running.activeTurnId).toBeUndefined();
  expect(await interruptChildTask(active.request, pair, duplicate, activeSignal(), vi.fn())).toBe(
    false,
  );
  expect(methods(active)).not.toContain("turn/interrupt");
});
