// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import {
  createDesktopToolTurn,
  unavailableDesktopTool,
} from "@host/codex/turns/desktopToolProtocol.ts";
import { createDesktopManagementTools } from "@host/workspace/resources/desktopManagementTools.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { transferProjectThread } from "@host/workspace/threads/transferProjectThread.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const sourceId = "10101010-1010-1010-1010-101010101010";
const forkId = "20202020-2020-2020-2020-202020202020";
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.resetAllMocks();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "codexbun-transfer-evidence-"));
  roots.push(root);
  const storePath = join(root, "registry");
  const store = createThreadStore(storePath);
  const add = (name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    return store.select(path);
  };
  const path = add("source");
  const destination = add("destination");
  const changed = vi.fn();
  const signal = new AbortController();
  const evidence = { enableDispatchTracking: vi.fn(), markDispatched: vi.fn() };
  type Operation = Parameters<typeof transferProjectThread>[4];
  const transfer = (operation: Operation, index = store, cancel = signal.signal) =>
    transferProjectThread(
      index,
      undefined,
      path,
      sourceId,
      operation,
      operation === "between_projects" ? destination : undefined,
      cancel,
      vi.fn(),
      changed,
      evidence,
    );
  const request = vi.fn<Awaited<ReturnType<typeof openAppServer>>["request"]>();
  vi.mocked(openAppServer).mockResolvedValue({ request, close: vi.fn(async () => {}) });
  const source = { id: sourceId, cwd: path, source: "cli", ephemeral: false, turns: [] };
  const fork = { ...source, cwd: destination, id: forkId };
  return { store, storePath, path, destination, source, fork, signal, transfer, request, evidence };
}

test("share does not mark during project verification but marks before the Core write", async () => {
  const { store, path, source, request, transfer, evidence } = fixture();
  store.linkCodexProject(
    path,
    "source",
    [],
    { projectId: "codex-project", shareThreads: true },
    false,
  );
  const checked = Promise.withResolvers<void>();
  const projects = Promise.withResolvers<{ data: unknown[] }>();
  request.mockImplementation(async (method) => {
    if (method === "thread/list") return { data: [source] };
    if (method === "thread/read") return { thread: source };
    if (method === "project/list") {
      checked.resolve();
      return projects.promise;
    }
    expect(method).toBe("thread/metadata/update");
    expect(evidence.markDispatched).toHaveBeenCalledOnce();
    return { thread: { ...source, projectId: "codex-project" } };
  });
  const running = transfer("share");
  await checked.promise;
  expect(evidence.enableDispatchTracking).toHaveBeenCalledOnce();
  expect(evidence.markDispatched).not.toHaveBeenCalled();
  projects.resolve({ data: [{ id: "codex-project", name: "source", roots: [{ path }] }] });
  await expect(running).resolves.toMatchObject({ shared: true });
});

test("migration reports that the destination was created when the source is not archived", async () => {
  const { store, path, destination, source, fork, signal, request } = fixture();
  request.mockImplementation(async (method, params) => {
    if (method === "thread/list") return { data: [source] };
    if (method === "thread/read")
      return { thread: (params as { threadId: string }).threadId === forkId ? fork : source };
    expect(method).toBe("thread/fork");
    return {
      thread: fork,
      cwd: destination,
      runtimeWorkspaceRoots: [destination],
      sandbox: { type: "readOnly", networkAccess: false },
      approvalPolicy: "never",
      approvalsReviewer: "user",
      activePermissionProfile: null,
    };
  });
  const archiveThreads = vi.fn(() => store.projectThreads(path));
  const tools = createDesktopManagementTools({
    store: { ...store, archiveThreads },
    readThreads: vi.fn(),
    assertProjectRemovable: vi.fn(),
    assertThreadIdle: vi.fn(),
  });
  await expect(
    tools.call(
      {
        name: "migrate_project_chat",
        threadId: "parent",
        turnId: "turn",
        callId: "call",
        arguments: {
          workspacePath: path,
          threadId: sourceId,
          direction: "between_projects",
          destinationPath: destination,
        },
      },
      signal.signal,
    ),
  ).resolves.toMatchObject({
    workspacePath: destination,
    threadId: forkId,
    sourceThreadId: sourceId,
    sourceArchived: false,
    message:
      "The destination chat was confirmed, but the source was not archived. Do not repeat the migration to archive the source.",
  });
  expect(archiveThreads).toHaveBeenCalledOnce();
  expect(request.mock.calls.filter(([method]) => method === "thread/fork")).toHaveLength(1);
  expect(store.projectThreads(destination).threads).toMatchObject([{ id: forkId }]);
});

test("a late fork receipt is recorded after cancellation; explicit resume verifies without forking again", async () => {
  const { store, storePath, path, destination, source, fork, signal, transfer, request, evidence } =
    fixture();
  const forkOpened = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<object>();
  request.mockImplementation(async (method, params) => {
    if (method === "thread/list") return { data: [source] };
    if (method === "thread/read")
      return { thread: (params as { threadId: string }).threadId === forkId ? fork : source };
    expect(method).toBe("thread/fork");
    forkOpened.resolve();
    return receipt.promise;
  });
  const running = transfer("between_projects");
  const stopped = expect(running).rejects.toMatchObject({ name: "AbortError" });
  await forkOpened.promise;
  const markedBeforeFork = evidence.markDispatched.mock.calls.length;
  signal.abort();
  receipt.resolve({
    thread: fork,
    cwd: destination,
    runtimeWorkspaceRoots: [destination],
    sandbox: { type: "readOnly", networkAccess: false },
    approvalPolicy: "never",
    approvalsReviewer: "user",
    activePermissionProfile: null,
  });
  await stopped;
  expect(markedBeforeFork).toBe(1);
  expect(store.projectThreads(destination).threads).toEqual([]);
  expect(store.projectThreads(path).overrides ?? []).toEqual([]);

  const reopened = createThreadStore(storePath);
  evidence.markDispatched.mockClear();
  await expect(
    transfer("between_projects", reopened, new AbortController().signal),
  ).resolves.toMatchObject({
    threadId: forkId,
    sourceArchived: true,
  });
  expect(request.mock.calls.filter(([method]) => method === "thread/fork")).toHaveLength(1);
  expect(evidence.markDispatched).toHaveBeenCalledTimes(2);
  expect(reopened.projectThreads(destination).threads).toMatchObject([{ id: forkId }]);
});

test("a transport-aborted fork remains uncertain after reopening and cannot be forked again", async () => {
  const { store, storePath, path, destination, source, signal, transfer, request, evidence } =
    fixture();
  const forkOpened = Promise.withResolvers<void>();
  let forkCalls = 0;
  vi.mocked(openAppServer).mockImplementation(async ({ signal: connectionSignal }) => {
    request.mockImplementation(async (method) => {
      if (method === "thread/list") return { data: [source] };
      if (method === "thread/read") return { thread: source };
      expect(method).toBe("thread/fork");
      if (++forkCalls > 1) throw new Error("a second fork was dispatched");
      const pending = Promise.withResolvers<never>();
      const abort = () =>
        pending.reject(
          new Error("Codex App Server cancelled", { cause: connectionSignal?.reason }),
        );
      connectionSignal?.addEventListener("abort", abort, { once: true });
      try {
        if (connectionSignal?.aborted) abort();
        forkOpened.resolve();
        return await pending.promise;
      } finally {
        connectionSignal?.removeEventListener("abort", abort);
      }
    });
    return { request, close: vi.fn(async () => {}) };
  });
  const running = transfer("between_projects");
  const stopped = expect(running).rejects.toMatchObject({
    message: "Codex App Server cancelled",
    cause: { name: "AbortError" },
  });
  await forkOpened.promise;
  signal.abort();
  await stopped;
  expect(evidence.markDispatched).toHaveBeenCalledOnce();
  expect(store.projectThreads(destination).threads).toEqual([]);
  expect(store.projectThreads(path).overrides ?? []).toEqual([]);

  // If the receipt was lost, Core may already have created the copy. Never issue another fork.
  const reopened = createThreadStore(storePath);
  await expect(
    transfer("between_projects", reopened, new AbortController().signal),
  ).rejects.toMatchObject({
    code: "migration_fork_unconfirmed",
    message: "The previous migration fork has no confirmed receipt. No new fork was requested.",
  });
  expect(forkCalls).toBe(1);
  expect(evidence.markDispatched).toHaveBeenCalledOnce();
});

test("the unresolved fork limit refuses new attempts without evicting earlier ones", async () => {
  const { store, destination, evidence } = fixture();
  const lost = new Error("receipt lost");
  const issue = vi.fn(async (_existing: unknown, _remember: unknown, beginFork: () => void) => {
    beginFork();
    throw lost;
  });
  for (let index = 0; index < 64; index++) {
    await expect(
      store.importThread(destination, "transfer", issue, `source-${index}`),
    ).rejects.toBe(lost);
  }
  await expect(
    store.importThread(destination, "transfer", issue, "overflow", false, evidence),
  ).rejects.toMatchObject({ reason: "capacity" });
  expect(evidence.markDispatched).not.toHaveBeenCalled();
  const resume = vi.fn(async () => forkId);
  await expect(
    store.importThread(destination, "transfer", resume, "source-0"),
  ).rejects.toMatchObject({ reason: "unconfirmed" });
  expect(resume).not.toHaveBeenCalled();
});

test("local import marks only an actual catalog commit, not an already-imported thread", async () => {
  const { store, path, source, request, transfer, evidence } = fixture();
  request.mockImplementation(async (method) => {
    if (method === "thread/list") return { data: [source] };
    expect(method).toBe("thread/read");
    return { thread: source };
  });
  const mark = evidence.markDispatched.mockImplementation(() => {
    expect(store.projectThreads(path).threads).toEqual([]);
  });
  await expect(transfer("from_codex")).resolves.toMatchObject({ imported: true });
  expect(mark).toHaveBeenCalledOnce();
  expect(store.projectThreads(path).threads).toMatchObject([{ id: sourceId }]);
  mark.mockClear();
  await expect(transfer("from_codex")).resolves.toMatchObject({ imported: true });
  expect(mark).not.toHaveBeenCalled();
});

test("transfer releases no-dispatch evidence before an uninstrumented import owner", async () => {
  const { store, path, source, request } = fixture();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<string>();
  const importThread = vi.fn(async () => {
    entered.resolve();
    return finish.promise;
  });
  request.mockImplementation(async (method) => {
    if (method === "thread/list") return { data: [source] };
    expect(method).toBe("thread/read");
    return { thread: source };
  });
  const args = {
    threadId: "parent",
    turnId: "turn",
    tool: "migrate_project_chat",
    callId: "import",
    arguments: {},
  };
  const turn = createDesktopToolTurn(args.threadId, new Set([args.tool]), (dispatch, signal) =>
    transferProjectThread(
      { ...store, importThread },
      undefined,
      path,
      sourceId,
      "from_codex",
      undefined,
      signal,
      vi.fn(),
      vi.fn(),
      dispatch,
    ),
  );
  turn.bind(args.turnId);
  const abort = new AbortController();
  try {
    const result = turn.request(args, abort.signal);
    await entered.promise;
    abort.abort();
    await expect(result).resolves.toBe(unavailableDesktopTool);
    await expect(turn.request(args, new AbortController().signal)).resolves.toBe(
      unavailableDesktopTool,
    );
    expect(importThread).toHaveBeenCalledOnce();
  } finally {
    finish.resolve(sourceId);
    turn.close();
  }
});
