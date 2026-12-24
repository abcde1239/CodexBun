// @vitest-environment node
import { lookup } from "node:dns/promises";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openConversation } from "@host/codex/client/conversation.ts";
import {
  createDesktopToolTurn,
  unavailableDesktopTool,
} from "@host/codex/turns/desktopToolProtocol.ts";
import { ConversationProviderMismatch } from "@host/codex/turns/turnFailure.ts";
import { LostTurnReceipt } from "@host/codex/turns/turnReconciliation.ts";
import { readProjectThreadPreview } from "@host/codex/threads/projectThreads.ts";
import { mergeThreads } from "@host/workspace/threads/threadCatalog.ts";
import type { DesktopToolRequest, DesktopTools } from "@host/platform/toolContract.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createSideChat } from "@host/workspace/sidechat/controller.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import {
  desktopManagementForTurn,
  createDesktopManagementTools,
} from "@host/workspace/resources/desktopManagementTools.ts";
import {
  hostToolPreferences,
  resourceManager,
} from "@host/workspace/resources/resourceManagement.ts";
import { externalAgentRequests } from "@host/app/window/rpc/externalAgentRequests.ts";
import { createAgentProfiles } from "@host/workspace/resources/agentProfiles.ts";
import { createDesktopToolRegistration } from "@host/codex/turns/desktopToolRegistration.ts";
import { windowApprovals } from "@host/workspace/turns/windowApprovals.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import type { HostApproval, HostChoice } from "@shared/conversation/hostApproval.ts";

vi.mock("node:dns/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:dns/promises")>()),
  lookup: vi.fn(),
}));
vi.mock("@host/codex/client/conversation.ts", () => ({ openConversation: vi.fn() }));
vi.mock("@host/codex/threads/projectThreads.ts", () => ({
  fetchProjectThreads: vi.fn(async () => []),
  fetchProjectThreadScan: vi.fn(async () => ({ threads: [], reachedScanLimit: false })),
  readProjectThreadHistory: vi.fn(async () => []),
  readProjectThreadPreview: vi.fn(),
}));

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.resetAllMocks();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "desktop-management-"));
  const store = createThreadStore(join(root, "registry"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const add = (name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    return store.select(path);
  };
  const other = add("other");
  const path = add("current");
  return { store, path, other, add };
}

function request(name: string, args: unknown, threadId = "parent", turnId = "turn-parent") {
  return { name, arguments: args, threadId, turnId, callId: "call" } satisfies DesktopToolRequest;
}

test("a persisted host-tool switch rejects stale calls and stale or forged settings actions", async () => {
  const { store, path } = fixture();
  const signal = new AbortController().signal;
  const manager = resourceManager(path, () => path, signal);
  const tools = createDesktopManagementTools({
    store,
    toolEnabled: hostToolPreferences(path).enabled,
    readThreads: async () => mergeThreads(store.projectThreads(path)),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const name = "list_registered_projects";
  const group = "tools";
  const row = (await manager.list({ group })).entries.find((row) => row.description === name)!;
  expect(tools.specs.some((s) => s.name === name)).toBe(true);
  const disable = { group, key: row.key, action: "disable" } as const;
  await expect(manager.change({ ...disable, key: "../escape" })).rejects.toThrow();
  await manager.change(disable);
  expect(hostToolPreferences(path).enabled(name)).toBe(false);
  expect(tools.specs.some((s) => s.name === name)).toBe(false);
  await expect(tools.call(request(name, {}), signal)).rejects.toMatchObject({
    code: "not_allowed",
  });
  await expect(manager.change(disable)).rejects.toThrow();
  await manager.change({ ...disable, action: "enable" });
  expect(tools.specs.some((s) => s.name === name)).toBe(true);
  await expect(tools.call(request(name, {}), signal)).resolves.toBeDefined();
});

test("the built-in theme tool follows the catalog switch, foreground main chat and write approvals", async () => {
  const { store, path } = fixture();
  const signal = new AbortController().signal;
  const manager = resourceManager(path, () => path, signal);
  const entry = (await manager.list({ group: "tools" })).entries.find(
    (row) => row.description === "theme_create",
  )!;
  expect(entry).toMatchObject({ title: "创建和调整主题", source: "CodexBun", state: "enabled" });
  const beforeSave = vi.fn(async () => {});
  const themeTool = vi.fn(async (request: DesktopToolRequest) => {
    await beforeSave();
    request.enableDispatchTracking?.();
    request.markDispatched?.();
    return { saved: true };
  });
  const tools = createDesktopManagementTools({
    store,
    themeTool,
    toolEnabled: hostToolPreferences(path).enabled,
    readThreads: vi.fn(),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const confirm = vi.fn(async () => false);
  const current = vi.fn();
  const writable = desktopManagementForTurn(
    tools,
    "request-approval",
    current,
    signal,
    confirm,
    true,
  );
  const releaseTracking = vi.fn();
  const enableDispatchTracking = vi.fn(() => releaseTracking);
  const markDispatched = vi.fn();
  const write = {
    ...request("theme_create", { action: "create" }),
    enableDispatchTracking,
    markDispatched,
  };
  expect(writable.specs.map((s) => s.name)).toContain("theme_create");
  for (const restricted of [
    desktopManagementForTurn(tools, "read-only", current, signal, confirm, true),
    desktopManagementForTurn(tools, "full-access", current, signal, confirm),
  ]) {
    expect(restricted.specs.map((s) => s.name)).not.toContain("theme_create");
    await expect(restricted.call(write, signal)).rejects.toMatchObject({ code: "not_allowed" });
  }
  await expect(writable.call(write, signal)).rejects.toMatchObject({ code: "declined" });
  expect(themeTool).not.toHaveBeenCalled();
  expect(markDispatched).not.toHaveBeenCalled();
  expect(enableDispatchTracking).toHaveBeenCalledOnce();
  expect(releaseTracking).not.toHaveBeenCalled();
  enableDispatchTracking.mockClear();
  confirm.mockResolvedValue(true);
  await writable.call(write, signal);
  expect(themeTool).toHaveBeenCalledTimes(1);
  expect(themeTool.mock.calls[0]?.[0]).toMatchObject({
    callId: write.callId,
    threadId: write.threadId,
    turnId: write.turnId,
    enableDispatchTracking,
  });
  expect(enableDispatchTracking).toHaveBeenCalledTimes(2);
  expect(releaseTracking).toHaveBeenCalledBefore(themeTool);
  expect(markDispatched).toHaveBeenCalledOnce();

  // The approval is current, but foreground ownership is lost during theme preflight.
  beforeSave.mockImplementationOnce(async () => {
    current.mockImplementationOnce(() => {
      throw new Error("Foreground owner was lost");
    });
  });
  await expect(writable.call(write, signal)).rejects.toThrow("Foreground owner was lost");
  expect(markDispatched).toHaveBeenCalledOnce();
  await manager.change({ group: "tools", key: entry.key, action: "disable" });
  expect(writable.specs.map((s) => s.name)).not.toContain("theme_create");
  await expect(writable.call(write, signal)).rejects.toMatchObject({ code: "not_allowed" });
  expect(themeTool).toHaveBeenCalledTimes(2);
});

test("archive previews distinguish a 16-line refusal from a 17-line preflight rejection", async () => {
  const { store, path } = fixture();
  const signal = new AbortController().signal;
  const present = vi.fn(async (): Promise<HostChoice> => "deny");
  const { confirmDesktopAction } = windowApprovals(present, vi.fn(), signal);
  const confirm = vi.fn(confirmDesktopAction);
  const readThreads = vi.fn();
  const tools = desktopManagementForTurn(
    createDesktopManagementTools({
      store,
      readThreads,
      assertThreadIdle: vi.fn(),
      assertProjectRemovable: vi.fn(),
    }),
    "request-approval",
    vi.fn(),
    signal,
    confirm,
  );
  const markDispatched = vi.fn();
  const archive = (count: number) => ({
    ...request("archive_project_threads", {
      workspacePath: path,
      threadIds: Array.from(
        { length: count },
        (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      ),
    }),
    markDispatched,
  });
  const atLimit = archive(11),
    over = archive(12);
  const details = JSON.stringify(atLimit.arguments, null, 2);
  const message = JSON.stringify(over.arguments, null, 2);
  expect(details.split("\n")).toHaveLength(16);
  expect(message.split("\n")).toHaveLength(17);
  expect(message.length).toBeLessThan(1000);
  await expect(tools.call(atLimit, signal)).rejects.toMatchObject({ code: "declined" });
  expect(present).toHaveBeenCalledWith(expect.objectContaining({ details }));
  await expect(tools.call(over, signal)).rejects.toMatchObject({
    code: "confirmation_preview_too_many_lines",
    message: "The confirmation preview exceeds 16 lines. The action was not dispatched.",
  });
  expect(confirm).toHaveBeenCalledOnce();
  await expect(
    confirmDesktopAction({ title: "Archive", message: message.replaceAll("\n", "\r\n") }, signal),
  ).resolves.toBe(false);
  expect(present).toHaveBeenCalledOnce();
  expect(readThreads).not.toHaveBeenCalled();
  expect(markDispatched).not.toHaveBeenCalled();
});

test("approval preview limit counts the complete serialized message only for an authorized tool", async () => {
  const { store, path } = fixture();
  const owner = new AbortController();
  const live = new AbortController().signal;
  const confirm = vi.fn(async () => false);
  const createChat = vi.fn().mockResolvedValue({ threadId: "child" });
  const markDispatched = vi.fn();
  let enabled = true;
  const tools = createDesktopManagementTools({
    store,
    createChat,
    toolEnabled: () => enabled,
    readThreads: vi.fn(),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const current = (req: DesktopToolRequest) => {
    if (req.threadId !== "parent") throw new Error("foreign owner");
  };
  const scoped = desktopManagementForTurn(
    tools,
    "request-approval",
    current,
    owner.signal,
    confirm,
  );
  const input = { workspacePath: path, prompt: "🐇" };
  input.prompt += "x".repeat(1000 - JSON.stringify(input, null, 2).length);
  const atLimit = request("create_project_chat", input);
  const over = {
    ...request(atLimit.name, { ...input, prompt: input.prompt + "x" }),
    markDispatched,
  };
  await expect(scoped.call(over, live)).rejects.toMatchObject({
    code: "confirmation_preview_too_long",
    message:
      "The confirmation preview exceeds 1000 UTF-16 code units. The action was not dispatched.",
  });
  await expect(
    scoped.call({ ...over, arguments: input.prompt.repeat(2) }, live),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  await expect(scoped.call({ ...over, name: "unknown" }, live)).rejects.toMatchObject({
    code: "confirmation_required",
  });
  const noHandler = desktopManagementForTurn(tools, "request-approval", current, owner.signal);
  await expect(noHandler.call(over, live)).rejects.toMatchObject({ code: "confirmation_required" });
  await expect(scoped.call({ ...over, threadId: "foreign" }, live)).rejects.toThrow(
    "foreign owner",
  );
  enabled = false;
  await expect(scoped.call(over, live)).rejects.toMatchObject({ code: "confirmation_required" });
  enabled = true;
  expect(confirm).not.toHaveBeenCalled();
  await expect(scoped.call(atLimit, live)).rejects.toMatchObject({ code: "declined" });
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ message: JSON.stringify(input, null, 2) }),
    expect.anything(),
  );
  owner.abort();
  await expect(scoped.call(over, live)).rejects.toMatchObject({ name: "AbortError" });
  expect(markDispatched).not.toHaveBeenCalled();
  expect(createChat).not.toHaveBeenCalled();
  const full = desktopManagementForTurn(tools, "full-access", current, live, confirm);
  await expect(full.call(over, live)).resolves.toMatchObject({ threadId: "child" });
  expect(createChat.mock.calls[0]?.[1]).toBe(input.prompt + "x");
  expect(confirm).toHaveBeenCalledOnce();
});

test("outer management approval proves no dispatch only until the handoff", async () => {
  const pendingApproval = Promise.withResolvers<boolean>();
  const approvalOpened = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const pendingResult = Promise.withResolvers<unknown>();
  const abortDuringApproval = new AbortController();
  const abortAfterApproval = new AbortController();
  const live = new AbortController().signal;
  const { store } = fixture();
  const tools = createDesktopManagementTools({
    store,
    themeTool: vi.fn(),
    createChat: vi.fn(),
    readThreads: vi.fn(),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const downstream = vi.fn<DesktopTools["call"]>(async () => {
    entered.resolve();
    return pendingResult.promise;
  });
  const confirm = vi
    .fn(async () => {
      approvalOpened.resolve();
      return pendingApproval.promise;
    })
    .mockResolvedValueOnce(true);
  const scoped = desktopManagementForTurn(
    { specs: tools.specs, call: downstream },
    "request-approval",
    vi.fn(),
    live,
    confirm,
    true,
  );
  const threadId = "parent";
  const turnId = "turn-parent";
  const turn = createDesktopToolTurn(
    threadId,
    new Set(scoped.specs.map((s) => s.name)),
    scoped.call,
  );
  turn.bind(turnId);
  const child = {
    threadId,
    turnId,
    callId: "child",
    tool: "create_project_chat",
    arguments: { workspacePath: "project", prompt: "separate task" },
  };
  const theme = {
    threadId,
    turnId,
    callId: "theme",
    tool: "theme_create",
    arguments: { action: "create" },
  };
  try {
    // The approved child reaches an uninstrumented owner, so a missing mark is opaque.
    const active = turn.request(child, abortAfterApproval.signal);
    await entered.promise;
    abortAfterApproval.abort();
    await expect(active).resolves.toBe(unavailableDesktopTool);

    const waiting = turn.request(theme, abortDuringApproval.signal);
    await approvalOpened.promise;
    abortDuringApproval.abort();
    const stopped = await waiting;
    expect(stopped).toEqual({
      success: false,
      contentItems: [{ type: "inputText", text: "The desktop tool call stopped before dispatch." }],
    });
    pendingApproval.resolve(true);
    await expect(turn.request(theme, live)).resolves.toBe(stopped);
    expect(downstream).toHaveBeenCalledTimes(1);
  } finally {
    turn.close();
    pendingApproval.resolve(false);
    pendingResult.resolve({});
  }
});

test.each(["read_project_chat_record", "organize_project_chat", "archive_project_threads"])(
  "%s reports incomplete discovery only for a still-authorized project lookup",
  async (name) => {
    const { store, path } = fixture();
    store.registerMobileThread(path, "hidden", "Archived");
    store.archiveThreads(path, store.projectThreads(path).threads);
    let partialReason: "engine_scan_limit" | "engine_discovery_failed" | undefined;
    let enabled = true,
      current = true;
    let duringScan: () => void = () => {};
    const signal = new AbortController().signal;
    const markDispatched = vi.fn();
    const tools = desktopManagementForTurn(
      createDesktopManagementTools({
        store,
        toolEnabled: () => enabled,
        readThreads: async () => {
          const catalog = mergeThreads(store.projectThreads(path));
          duringScan();
          return { ...catalog, partialReason };
        },
        assertThreadIdle: vi.fn(),
        assertProjectRemovable: vi.fn(),
      }),
      "full-access",
      () => {
        if (!current) throw new Error("stale owner");
      },
      signal,
    );
    const call = (id = "missing", workspacePath = path) => {
      const target =
        name === "archive_project_threads"
          ? { threadIds: [id] }
          : {
              threadId: id,
              ...(name === "organize_project_chat" && { action: "rename", title: "New" }),
            };
      return tools.call({ ...request(name, { workspacePath, ...target }), markDispatched }, signal);
    };
    await expect(call()).rejects.toMatchObject({ code: "thread_not_found" });
    for (partialReason of ["engine_scan_limit", "engine_discovery_failed"] as const) {
      await expect(call()).rejects.toMatchObject({ code: "thread_catalog_incomplete" });
    }
    await expect(call("hidden")).rejects.toMatchObject({ code: "thread_not_found" });
    if (name === "archive_project_threads") {
      await expect(
        tools.call(
          {
            ...request(name, { workspacePath: path, threadIds: ["missing", "hidden"] }),
            markDispatched,
          },
          signal,
        ),
      ).rejects.toMatchObject({ code: "thread_not_found" });
    }
    await expect(call("missing", "foreign")).rejects.toMatchObject({ code: "project_not_found" });
    duringScan = () => {
      enabled = false;
    };
    await expect(call()).rejects.toMatchObject({ code: "not_allowed" });
    enabled = true;
    duringScan = () => {
      current = false;
    };
    await expect(call()).rejects.toThrow("stale owner");
    current = true;
    duringScan = () =>
      store.linkCodexProject(
        path,
        "Project",
        [],
        { projectId: "linked", shareThreads: false },
        false,
      );
    await expect(call()).rejects.toMatchObject({ code: "changed" });
    duringScan = () => {};
    await expect(call()).rejects.toMatchObject({ code: "thread_not_found" });
    duringScan = () => store.removeSavedProject(path);
    await expect(call()).rejects.toMatchObject({ code: "project_not_found" });
    expect(markDispatched).not.toHaveBeenCalled();
    expect(readProjectThreadPreview).not.toHaveBeenCalled();
  },
);

test.each(["catalog", "history"])(
  "a visible chat loses its owner during %s without an abort",
  async (stage) => {
    const { store, path } = fixture();
    store.registerMobileThread(path, "record", "Visible");
    const signal = new AbortController().signal;
    let current = true;
    const tools = desktopManagementForTurn(
      createDesktopManagementTools({
        store,
        readThreads: async () => {
          if (stage === "catalog") current = false;
          return mergeThreads(store.projectThreads(path));
        },
        assertThreadIdle: vi.fn(),
        assertProjectRemovable: vi.fn(),
      }),
      "read-only",
      () => {
        if (!current) throw new Error("stale owner");
      },
      signal,
    );
    vi.mocked(readProjectThreadPreview).mockImplementation(async () => {
      current = false;
      return [];
    });
    const read = request("read_project_chat_record", { workspacePath: path, threadId: "record" });
    await expect(tools.call(read, signal)).rejects.toThrow("stale owner");
    expect(signal.aborted).toBe(false);
    expect(readProjectThreadPreview).toHaveBeenCalledTimes(stage === "catalog" ? 0 : 1);
  },
);

test.each([undefined, "engine_scan_limit"] as const)(
  "organizing reads bounded text, preserves selection and supports archive and restore (partialReason: %s)",
  async (partialReason) => {
    const { store, path } = fixture();
    store.bind(path, "selected", "Current");
    store.registerMobileThread(path, "record", "Old");
    const tools = createDesktopManagementTools({
      store,
      readThreads: async (p) => ({ ...mergeThreads(store.projectThreads(p)), partialReason }),
      assertThreadIdle: vi.fn(),
      assertProjectRemovable: vi.fn(),
    });
    const signal = new AbortController().signal;
    const call = (name: string, extra: Record<string, unknown> = {}) =>
      tools.call(request(name, { workspacePath: path, threadId: "record", ...extra }), signal);
    const prompt = "x".repeat(1793) + "🐇";
    vi.mocked(readProjectThreadPreview).mockResolvedValue([
      { turnId: "one", prompt, replies: [{ id: "reply", text: "done" }] },
    ]);
    const first = (await call("read_project_chat_record")) as {
      text: string;
      next: Record<string, number>;
    };
    const second = (await call("read_project_chat_record", first.next)) as {
      text: string;
      next: null;
    };
    expect(first.text + second.text).toBe("User: " + prompt + "\n\nAssistant: done");
    expect(first.text.endsWith("\uD83D")).toBe(false);
    expect(second.next).toBeNull();
    await call("organize_project_chat", { action: "rename", title: "整理后" });
    await tools.call(
      request("archive_project_threads", { workspacePath: path, threadIds: ["record"] }),
      signal,
    );
    await expect(call("read_project_chat_record")).rejects.toMatchObject({
      code: "thread_not_found",
    });
    await call("organize_project_chat", { action: "restore" });
    expect(mergeThreads(store.projectThreads(path))).toMatchObject({
      activeThreadId: "selected",
      threads: [{ id: "selected" }, { id: "record", title: "整理后" }],
    });
    await expect(
      call("migrate_project_chat", { direction: "between_projects", destinationPath: "unknown" }),
    ).rejects.toMatchObject({ code: "project_not_found" });
  },
);

test("a destination remembers an acknowledged migration across a failed verification and restart", async () => {
  const { store, path, other } = fixture();
  const id = "source";
  store.bind(path, id, "Original");
  store.bind(other, "selected", "Selected");
  await expect(
    store.importThread(
      other,
      "Original",
      async (existing, remember, beginFork) => {
        expect(existing).toBeUndefined();
        beginFork();
        remember("fork");
        throw new Error("read interrupted");
      },
      id,
    ),
  ).rejects.toThrow("read interrupted");
  expect(store.projectThreads(other).threads).toHaveLength(1);
  const reopened = createThreadStore(join(path, "..", "registry"));
  await reopened.importThread(
    other,
    "Original",
    async (existing) => {
      expect(existing).toBe("fork");
      return existing!;
    },
    id,
  );
  expect(reopened.projectThreads(other)).toMatchObject({
    activeThreadId: "selected",
    threads: [{ id: "selected" }, { id: "fork" }],
  });
  expect(reopened.projectThreads(path).activeThreadId).toBe(id);
});

test("projects and threads paginate with exact IDs and available timestamps under the wire cap", async () => {
  const { store, path, add } = fixture();
  for (let index = 0; index < 25; index++) add("project-" + index);
  const threads = Array.from({ length: 100 }, (_, index) => ({
    id: "thread-" + index,
    title: "旧".repeat(160),
    updatedAt: 1000 - index,
    privateText: "not returned",
  }));
  const service = createDesktopManagementTools({
    store,
    readThreads: async () => ({ activeThreadId: null, threads }),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const signal = new AbortController().signal;
  const first = await service.call(request("list_registered_projects", {}), signal);
  expect(first).toMatchObject({ projects: expect.any(Array), nextCursor: 20 });
  await expect(
    service.call(request("list_registered_projects", { offset: 20 }), signal),
  ).resolves.toMatchObject({ nextCursor: null });
  let next: number | null = 0;
  const collected: (typeof threads)[number][] = [];
  while (next !== null) {
    const result = (await service.call(
      request("list_project_threads", { workspacePath: path, offset: next }),
      signal,
    )) as { threads: typeof threads; nextCursor: number | null };
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(16_384);
    collected.push(...result.threads);
    next = result.nextCursor;
  }
  expect(collected).toEqual(threads.map(({ id, title, updatedAt }) => ({ id, title, updatedAt })));
});

test("archive reports locked post-state and removal confirms the exact other project", async () => {
  const { store, path, other } = fixture();
  store.registerMobileThread(path, "one", "One");
  store.registerMobileThread(path, "two", "Two");
  const changed = vi.fn();
  const markArchive = vi.fn();
  const assertProjectRemovable = vi.fn();
  const markDispatched = vi.fn(() => {
    expect(assertProjectRemovable).toHaveBeenCalledTimes(3);
    expect(store.savedPaths()).toContain(other);
  });
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const service = createDesktopManagementTools({
    store: {
      ...store,
      archiveThreads(workspacePath, rows) {
        expect(markArchive).toHaveBeenCalledOnce();
        store.activate(workspacePath, "two");
        return store.archiveThreads(workspacePath, rows);
      },
    },
    readThreads: async (workspacePath) => store.projectThreads(workspacePath),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable,
    confirm,
    changed,
  });
  const signal = new AbortController().signal;
  await expect(
    service.call(
      {
        ...request("archive_project_threads", { workspacePath: path, threadIds: ["one", "two"] }),
        markDispatched: markArchive,
      },
      signal,
    ),
  ).resolves.toEqual({
    workspacePath: path,
    archivedThreadIds: ["one"],
    skippedThreadIds: ["two"],
  });
  expect(confirm).not.toHaveBeenCalled();
  const remove = {
    ...request("remove_registered_project", { workspacePath: other }),
    markDispatched,
  };
  await expect(service.call(remove, signal)).resolves.toMatchObject({
    workspacePath: other,
    removed: false,
    reason: "declined",
    retryAutomatically: false,
    message: "未获得移除项目的确认。不要自动重试，只有用户再次明确提出时才能重新请求。",
  });
  expect(store.savedPaths()).toContain(other);
  expect(markDispatched).not.toHaveBeenCalled();
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining(other) }),
    signal,
  );
  await expect(service.call(remove, signal)).resolves.toEqual({
    workspacePath: other,
    removed: true,
  });
  expect(markDispatched).toHaveBeenCalledOnce();
  expect(store.savedPaths()).not.toContain(other);
  expect(changed.mock.calls).toEqual([
    [path, "threads"],
    [other, undefined],
  ]);
});

test("aborting while native confirmation is pending prevents the removal", async () => {
  const { store, other } = fixture();
  const answer = Promise.withResolvers<boolean>();
  const confirm = vi.fn(() => answer.promise);
  const changed = vi.fn();
  const service = createDesktopManagementTools({
    store,
    readThreads: async (path) => store.projectThreads(path),
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
    confirm,
    changed,
  });
  const abort = new AbortController();
  const enableDispatchTracking = vi.fn();
  const markDispatched = vi.fn();
  const pending = service.call(
    {
      ...request("remove_registered_project", { workspacePath: other }),
      enableDispatchTracking,
      markDispatched,
    },
    abort.signal,
  );
  expect(confirm).toHaveBeenCalledOnce();
  expect(enableDispatchTracking).toHaveBeenCalledOnce();
  abort.abort();
  answer.resolve(true);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(markDispatched).not.toHaveBeenCalled();
  expect(store.savedPaths()).toContain(other);
  expect(changed).not.toHaveBeenCalled();
});

function mockEngine(threadId: string) {
  const opened = Promise.withResolvers<DesktopTools>();
  const running = Promise.withResolvers<void>();
  let options: Parameters<typeof openConversation>[0];
  let turn = "turn-" + threadId;
  let finish = running.resolve;
  const sendMessage = vi.fn(async (_prompt: string) => {
    options.onEvent({ type: "turn", threadId, turnId: turn });
    await running.promise;
  });
  const close = vi.fn(async () => finish());
  function engine(input: Parameters<typeof openConversation>[0]) {
    options = input;
    opened.resolve(input.desktopTools!);
    return {
      threadId,
      history: [],
      sendMessage,
      close,
      steerTurn: vi.fn(),
      interruptTurn: vi.fn(),
      decideCommandApproval: vi.fn(),
      decideFileApproval: vi.fn(),
      answerPlanQuestion: vi.fn(),
      listMcpDirectory: vi.fn(),
      verifyComposerResources: vi.fn(),
      revertForEdit: vi.fn(),
    } satisfies Awaited<ReturnType<typeof openConversation>>;
  }
  return {
    engine,
    opened: opened.promise,
    close,
    sendMessage,
    finish() {
      options.onEvent({ type: "completed", threadId, turnId: turn });
      finish();
    },
    next(turnId: string) {
      turn = turnId;
      const pending = Promise.withResolvers<void>();
      finish = pending.resolve;
      sendMessage.mockImplementationOnce(async () => {
        options.onEvent({ type: "turn", threadId, turnId });
        await pending.promise;
      });
    },
  };
}

test.each(["pre-send rejection", "lost start receipt", "unclassified failure"] as const)(
  "keeps the created child ID after %s without replaying the prompt",
  async (outcome) => {
    const { store, path, other } = fixture();
    const parent = mockEngine("parent");
    const child = mockEngine("child");
    if (outcome !== "pre-send rejection")
      child.sendMessage.mockRejectedValueOnce(
        outcome === "lost start receipt" ? new LostTurnReceipt() : new Error("Private failure"),
      );
    vi.mocked(openConversation)
      .mockImplementationOnce(async (options) => parent.engine(options))
      .mockImplementationOnce(async (options) => child.engine(options));
    const publish = vi.fn(({ workspacePath, event }: DesktopConversationEvent) => {
      // Inject a typed preflight failure after the host has registered the child but before send.
      if (outcome === "pre-send rejection" && workspacePath === other && event.type === "thread")
        throw new ConversationProviderMismatch("Preflight rejected after binding");
    });
    const host = createConcurrentWindowWorkspace(async () => [], { onEvent() {} }, publish, store);
    cleanups.push(() => host.close());
    await host.getConversationHistory({ workspacePath: path });
    host.submitMessage({
      workspacePath: path,
      expectedThreadId: null,
      requestId: "parent-request",
      text: "parent",
      permissionMode: "full-access",
    });
    const tools = await parent.opened;
    await vi.waitFor(() => expect(parent.sendMessage).toHaveBeenCalledOnce());
    const signal = new AbortController().signal;
    const result = await tools.call(
      request("create_project_chat", { workspacePath: other, prompt: "child prompt" }),
      signal,
    );
    expect(store.projectThreads(other).threads.map(({ id }) => id)).toEqual(["child"]);
    expect(child.sendMessage).toHaveBeenCalledTimes(outcome === "pre-send rejection" ? 0 : 1);
    if (outcome === "pre-send rejection") {
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          workspacePath: other,
          event: expect.objectContaining({ type: "error", submissionRejected: true }),
        }),
      );
      expect(result).toEqual({
        workspacePath: other,
        threadId: "child",
        started: false,
        message: "The chat was created, but its first prompt was not sent. Do not create it again.",
      });
    } else {
      if (outcome === "lost start receipt")
        expect(publish).toHaveBeenCalledWith(
          expect.objectContaining({
            workspacePath: other,
            event: expect.objectContaining({ type: "error", recoveryStatus: "unknown" }),
          }),
        );
      expect(result).toStrictEqual({
        workspacePath: other,
        threadId: "child",
        delivery: "unconfirmed",
        message:
          "The chat was created, but delivery of its first prompt was not confirmed. Do not recreate the chat or resend the prompt automatically.",
      });
    }
    parent.finish();
  },
);

test("desktop scheduler keeps the parent alive, protects mobile and child origins, and releases background lanes", async () => {
  const { store, path, other } = fixture();
  store.registerMobileThread(path, "idle-sibling", "Idle sibling");
  const parent = mockEngine("parent");
  const children = ["child-one", "child-two", "child-three"].map(mockEngine);
  const open = vi
    .mocked(openConversation)
    .mockImplementationOnce(async (options) => parent.engine(options));
  for (const child of children)
    open.mockImplementationOnce(async (options) => child.engine(options));
  const changed = vi.fn();
  const confirm = vi.fn();
  const publish = vi.fn();
  const host = createConcurrentWindowWorkspace(
    async () => [],
    { onEvent() {}, confirmDesktopAction: confirm, onDesktopCatalogChanged: changed },
    publish,
    store,
  );
  cleanups.push(() => host.close());
  await host.getConversationHistory({ workspacePath: path });
  host.submitMessage({
    workspacePath: path,
    expectedThreadId: null,
    requestId: "first",
    text: "parent",
    permissionMode: "full-access",
  });
  const parentTools = await parent.opened;
  await vi.waitFor(() => expect(parent.sendMessage).toHaveBeenCalled());
  expect(() =>
    host.submitMessage(
      {
        workspacePath: path,
        expectedThreadId: "parent",
        requestId: "mobile-overlap",
        text: "mobile",
      },
      "mobile",
    ),
  ).toThrow();
  expect(parent.sendMessage).toHaveBeenCalledOnce();
  const signal = new AbortController().signal;
  const call = (
    name: string,
    args: unknown,
    dispatch?: Pick<DesktopToolRequest, "enableDispatchTracking" | "markDispatched">,
  ) => parentTools.call({ ...request(name, args), ...dispatch }, signal);
  await expect(
    call("archive_project_threads", { workspacePath: path, threadIds: ["parent"] }),
  ).rejects.toMatchObject({ code: "busy" });
  await expect(
    call("archive_project_threads", { workspacePath: path, threadIds: ["idle-sibling"] }),
  ).resolves.toMatchObject({ archivedThreadIds: ["idle-sibling"] });
  await expect(call("remove_registered_project", { workspacePath: path })).rejects.toMatchObject({
    code: "busy",
  });
  for (const [index, id] of ["child-one", "child-two", "child-three"].entries()) {
    const enableDispatchTracking = vi.fn();
    const markDispatched = vi.fn();
    const result = await call(
      "create_project_chat",
      { workspacePath: other, prompt: "independent " + index },
      { enableDispatchTracking, markDispatched },
    );
    expect(enableDispatchTracking).toHaveBeenCalledOnce();
    expect(markDispatched).toHaveBeenCalledOnce();
    expect(markDispatched).toHaveBeenCalledBefore(children[index].sendMessage);
    expect(result).toEqual({ workspacePath: other, threadId: id, started: true });
    const childTools = await children[index].opened;
    expect(childTools.specs.map(({ name }) => name)).not.toContain("archive_project_threads");
    await expect(
      childTools.call(request("list_registered_projects", {}, id, "turn-" + id), signal),
    ).rejects.toMatchObject({ code: "not_allowed" });
    expect(children[index].sendMessage).toHaveBeenCalledWith("independent " + index);
  }
  const enableOverflowTracking = vi.fn();
  const markOverflow = vi.fn();
  await expect(
    call(
      "create_project_chat",
      { workspacePath: other, prompt: "overflow" },
      { enableDispatchTracking: enableOverflowTracking, markDispatched: markOverflow },
    ),
  ).rejects.toMatchObject({ code: "busy" });
  expect(enableOverflowTracking).toHaveBeenCalledOnce();
  expect(markOverflow).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  expect(store.lastWorkspace()).toBe(path);
  expect(store.projectThreads(path).activeThreadId).toBe("parent");
  expect(store.projectThreads(other).activeThreadId).toBeNull();
  expect(store.projectThreads(other).threads.map(({ id }) => id)).toEqual([
    "child-one",
    "child-two",
    "child-three",
  ]);
  expect(parent.close).not.toHaveBeenCalled();
  expect(changed.mock.calls).toEqual([path, other, other, other].map((p) => [p, "threads"]));
  for (const child of children) child.finish();
  parent.finish();
  await new Promise<void>((done) => setImmediate(done));
  await vi.waitFor(() =>
    expect(children.every(({ close }) => close.mock.calls.length === 1)).toBe(true),
  );
  const mobile = mockEngine("parent");
  mobile.next("mobile-turn");
  open.mockImplementationOnce(async (options) => mobile.engine(options));
  host.submitMessage(
    { workspacePath: path, expectedThreadId: "parent", requestId: "remote", text: "mobile" },
    "mobile",
  );
  await vi.waitFor(() => expect(mobile.sendMessage).toHaveBeenCalledOnce());
  expect(() =>
    host.submitMessage({
      workspacePath: path,
      expectedThreadId: "parent",
      requestId: "desktop-overlap",
      text: "desktop",
    }),
  ).toThrow();
  expect(mobile.sendMessage).toHaveBeenCalledOnce();
  const mobileTools = await mobile.opened;
  await expect(
    mobileTools.call(request("list_registered_projects", {}, "parent", "mobile-turn"), signal),
  ).rejects.toMatchObject({ code: "not_allowed" });
  expect(open).toHaveBeenCalledTimes(5);
  expect(open.mock.calls.slice(1).every(([options]) => options.mode === "read-only")).toBe(true);
  mobile.finish();
  await new Promise<void>((done) => setImmediate(done));
  const reopened = mockEngine("child-one");
  reopened.next("human-child-turn");
  open.mockImplementationOnce(async (options) => reopened.engine(options));
  await host.openSavedProject({ workspacePath: other, threadId: "child-one" });
  await host.getConversationHistory({ workspacePath: other });
  host.submitMessage({
    workspacePath: other,
    expectedThreadId: "child-one",
    requestId: "human-child",
    text: "list registered projects",
  });
  await vi.waitFor(() => expect(reopened.sendMessage).toHaveBeenCalledOnce());
  const reopenedTools = await reopened.opened;
  expect(reopenedTools.specs.map(({ name }) => name)).not.toContain("archive_project_threads");
  await expect(
    reopenedTools.call(
      request(
        "archive_project_threads",
        { workspacePath: other, threadIds: ["child-two"] },
        "child-one",
        "human-child-turn",
      ),
      signal,
    ),
  ).rejects.toMatchObject({ code: "not_allowed" });
  await expect(
    reopenedTools.call(
      request("list_registered_projects", {}, "child-one", "human-child-turn"),
      signal,
    ),
  ).resolves.toMatchObject({ projects: expect.any(Array) });
  reopened.finish();
});

test("session search stays within the registered project and returns literal matches in titles and messages", async () => {
  const { store, path, other } = fixture();
  const signal = new AbortController().signal;
  const thread = "session_search";
  const preview = vi.mocked(readProjectThreadPreview);
  const archived = { id: "archived", title: "[needle]" };
  store.bind(path, "local-title", "Title with [NEEDLE]");
  store.archiveThreads(path, [archived]);
  const readThreads = vi.fn(async (pathToRead: string) => ({
    ...mergeThreads(store.projectThreads(pathToRead), [
      archived,
      { id: "parent", title: "Current [needle]" },
      { id: "external", title: "Ordinary title" },
      { id: "regex-trap", title: "n" },
      { id: "failed", title: "Unverified [needle]" },
    ]),
    partialReason: "engine_scan_limit" as const,
  }));
  preview.mockImplementation(async (_path, _binary, _signal, id) => {
    if (id === "failed") throw new Error("private error detail");
    if (id === "regex-trap") return [{ turnId: "trap", prompt: "n", replies: [] }];
    return [
      {
        turnId: "source-turn",
        prompt: "No match in this prompt.",
        replies: [{ id: "reply", text: `${"a".repeat(511995)} [Needle] ${"z".repeat(120)}` }],
      },
      ...Array.from({ length: 130 }, (_, i) => ({
        turnId: `later-${i}`,
        prompt: "recent",
        replies: [],
      })),
    ];
  });
  const confirm = vi.fn();
  const tools = desktopManagementForTurn(
    createDesktopManagementTools({
      store,
      readThreads,
      assertThreadIdle: vi.fn(),
      assertProjectRemovable: vi.fn(),
    }),
    "read-only",
    vi.fn(),
    signal,
    confirm,
  );
  expect(tools.specs.some(({ name }) => name === thread)).toBe(true);
  await expect(tools.call(request(thread, { query: "[needle]" }), signal)).rejects.toMatchObject({
    code: "invalid_arguments",
  });
  await expect(
    tools.call(
      request(thread, { query: "[needle]", workspacePath: join(path, "unregistered") }),
      signal,
    ),
  ).rejects.toMatchObject({ code: "project_not_found" });
  await expect(
    tools.call(request(thread, { query: "[needle]", workspacePath: path }), signal),
  ).resolves.toEqual({
    workspacePath: path,
    matches: [
      {
        threadId: "local-title",
        title: "Title with [NEEDLE]",
        source: "title",
        snippet: "Title with [NEEDLE]",
      },
      {
        threadId: "external",
        title: "Ordinary title",
        source: "assistant",
        turnId: "source-turn",
        turnIndex: 0,
        snippet: expect.stringMatching(/^\u2026a+ \[Needle\] z+\u2026$/u),
      },
    ],
    scannedThreads: 4,
    partial: true,
    partialReasons: ["engine_scan_limit", "history_unavailable"],
    nextCursor: null,
  });
  expect(readThreads).toHaveBeenCalledExactlyOnceWith(path, expect.any(AbortSignal));
  expect(preview.mock.calls.map(([workspace, , , id]) => [workspace, id])).toEqual([
    [path, "regex-trap"],
    [path, "failed"],
    [path, "external"],
  ]);
  expect(confirm).not.toHaveBeenCalled();
  expect(store.lastWorkspace()).toBe(path);
  expect(store.savedProjectSettings(other)).toBeDefined();
});

test("session search caps sequential reads, paginates an empty page, and cancels without releasing a snippet", async () => {
  const { store, path } = fixture();
  const preview = vi.mocked(readProjectThreadPreview);
  const rows = Array.from({ length: 10 }, (_, i) => ({
    id: `id-${i}`,
    title: `Chat ${i}`,
    updatedAt: 100 - i,
  }));
  const catalog = { activeThreadId: null, threads: rows };
  const signal = new AbortController().signal;
  const tools = createDesktopManagementTools({
    store,
    readThreads: async () => catalog,
    assertThreadIdle: vi.fn(),
    assertProjectRemovable: vi.fn(),
  });
  const call = (input: object = {}, owner: AbortSignal = signal) =>
    tools.call(request("session_search", { workspacePath: path, query: "find", ...input }), owner);
  preview.mockResolvedValue([]);
  const cursor = { threadId: "id-7", updatedAt: 93 };
  await expect(call()).resolves.toEqual({
    workspacePath: path,
    matches: [],
    scannedThreads: 8,
    partial: false,
    partialReasons: [],
    nextCursor: cursor,
  });
  expect(preview).toHaveBeenCalledTimes(8);
  // Updating an already scanned chat moves it earlier without changing the page boundary.
  rows[7]!.updatedAt = 200;
  await expect(call({ cursor })).resolves.toMatchObject({ scannedThreads: 2, nextCursor: null });
  expect(preview.mock.calls.map(([, , , id]) => id)).toEqual(rows.map(({ id }) => id));

  const deferred = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<AbortSignal>();
  preview.mockClear().mockImplementationOnce(async (_path, _binary, readSignal) => {
    waiting.resolve(readSignal);
    await deferred.promise;
    return [{ turnId: "late", prompt: "find", replies: [] }];
  });
  const controller = new AbortController();
  const result = call({}, controller.signal);
  const readSignal = await waiting.promise;
  await expect(call()).rejects.toMatchObject({ code: "busy" });
  controller.abort();
  expect(readSignal.aborted).toBe(true);
  deferred.resolve();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(preview).toHaveBeenCalledOnce();
});

test("switching desktop projects dismisses pending web extraction consent and cannot approve the old turn", async () => {
  const { store, path, other } = fixture();
  const parent = mockEngine("parent");
  vi.mocked(openConversation).mockImplementationOnce(async (options) => parent.engine(options));
  const show = Promise.withResolvers<HostApproval>();
  const choose = Promise.withResolvers<HostChoice>();
  const dismiss = vi.fn();
  const { confirmDesktopAction } = windowApprovals(
    (request) => {
      show.resolve(request);
      return choose.promise;
    },
    dismiss,
    new AbortController().signal,
  );
  const host = createConcurrentWindowWorkspace(
    async () => [],
    { onEvent() {}, confirmDesktopAction },
    vi.fn(),
    store,
  );
  cleanups.push(() => host.close());
  await host.getConversationHistory({ workspacePath: path });
  host.submitMessage({
    workspacePath: path,
    expectedThreadId: null,
    requestId: "web-read",
    text: "read the exact URL",
    permissionMode: "request-approval",
  });
  const tools = await parent.opened;
  await vi.waitFor(() => expect(parent.sendMessage).toHaveBeenCalled());
  const url = "https://public.site/article";
  const call = () => tools.call(request("web_extract", { url }), new AbortController().signal);
  const pending = call();
  const result = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  const approval = await show.promise;
  expect(approval).toMatchObject({ allowSession: false, details: expect.stringContaining(url) });
  await host.openSavedProject({ workspacePath: other, threadId: null });
  await result;
  expect(dismiss).toHaveBeenCalledExactlyOnceWith(approval.id);
  choose.resolve("once");
  await expect(call()).rejects.toMatchObject({ code: "not_allowed" });
  parent.finish();
});

test("switching projects invalidates a side chat web approval even while the side turn is retained", async () => {
  const { store, path, other } = fixture();
  const side = mockEngine("side");
  vi.mocked(openConversation).mockImplementationOnce(async (options) => side.engine(options));
  vi.mocked(lookup).mockRejectedValue(new Error("Unexpected DNS lookup"));
  const approved = Promise.withResolvers<boolean>();
  const confirmDesktopAction = vi.fn(() => approved.promise);
  // Keep the shared session alive to exercise the runtime fallback independently of teardown.
  const shared = createSideChat();
  const host = createWindowWorkspace(
    async () => [],
    { onEvent() {}, confirmDesktopAction },
    undefined,
    store,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    shared,
  );
  cleanups.push(
    () => host.close(),
    () => shared.close(),
  );
  await host.getConversationHistory({ workspacePath: path });
  const reply = host.sendSideChat({
    workspacePath: path,
    requestId: "side-web-read",
    conversationId: "side",
    expectedThreadId: null,
    text: "read the exact URL",
    permissionMode: "request-approval",
  });
  void reply.catch(() => {});
  const tools = await side.opened;
  await vi.waitFor(() => expect(side.sendMessage).toHaveBeenCalledOnce());
  const call = () =>
    tools.call(
      request("web_extract", { url: "https://public.site/article" }, "side", "turn-side"),
      new AbortController().signal,
    );
  const result = call();
  void result.catch(() => {});
  await vi.waitFor(() => expect(confirmDesktopAction).toHaveBeenCalledOnce());
  await host.openSavedProject({ workspacePath: other, threadId: null });
  expect(side.close).not.toHaveBeenCalled();
  expect(host.getWorkspace()?.path).toBe(other);
  approved.resolve(true);
  await expect(result).rejects.toMatchObject({ code: "not_allowed" });
  await expect(call()).rejects.toMatchObject({ code: "not_allowed" });
  expect(confirmDesktopAction).toHaveBeenCalledOnce();
  expect(lookup).not.toHaveBeenCalled();
  side.finish();
  await reply;
});

test("the foreground model and summary share an approved delegation; duplicate tool receipts never resend", async () => {
  const { store, path } = fixture();
  const threadId = "11111111-1111-4111-8111-111111111111";
  const parent = mockEngine(threadId);
  vi.mocked(openConversation).mockImplementationOnce(async (options) => parent.engine(options));
  const window = new AbortController();
  const changed = vi.fn();
  const show = vi.fn<(request: HostApproval) => Promise<HostChoice>>().mockResolvedValue("once");
  const { ask } = windowApprovals(show, vi.fn(), window.signal);
  const profiles = createAgentProfiles(path, {
    get: async () => JSON.stringify(["https://peer.example/", "fixture"]),
    set: async () => {},
    delete: async () => true,
  });
  const bridge = externalAgentRequests(
    {
      bindExternalChildren: (root, parent, lease) => host.bindExternalChildren(root, parent, lease),
    },
    path,
    window.signal,
    profiles,
    changed,
  );
  const host = createConcurrentWindowWorkspace(
    async () => [],
    { onEvent() {}, projectAgentTools: (root) => bridge.forProject(root, ask) },
    vi.fn(),
    store,
  );
  cleanups.push(
    () => host.close(),
    () => window.abort(),
    () => {
      vi.unstubAllGlobals();
    },
  );
  expect(bridge.forProject(path, ask)).toBeUndefined();
  const sent = vi.fn();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    if (!init.body)
      return Response.json({
        name: "Peer",
        capabilities: { streaming: false },
        supportedInterfaces: [
          { protocolBinding: "JSONRPC", protocolVersion: "1.0", url: "https://peer.example/" },
        ],
      });
    if (typeof init.body !== "string") throw Error("Expected JSON");
    const { id, params } = JSON.parse(init.body);
    sent(params.message);
    return Response.json({
      id,
      jsonrpc: "2.0",
      result: {
        task: {
          id: "remote",
          contextId: "session",
          status: { state: "TASK_STATE_COMPLETED" },
          artifacts: [{ parts: [{ text: "done" }] }],
        },
      },
    });
  });
  await bridge.externalAgentSettings({ action: "toggle", enabled: true });
  const {
    profiles: [profile],
  } = await bridge.externalAgentSettings({
    action: "add",
    address: "https://peer.example",
    bearer: "fixture",
  });
  await host.getConversationHistory({ workspacePath: path });
  host.submitMessage({
    workspacePath: path,
    expectedThreadId: null,
    requestId: "main",
    text: "delegate",
    permissionMode: "full-access",
  });
  const tools = await parent.opened;
  await vi.waitFor(() => expect(parent.sendMessage).toHaveBeenCalledOnce());
  const registration = createDesktopToolRegistration({
    managementTools: tools,
    localChat: false,
    ephemeral: false,
  });
  const { managementToolNames } = registration.snapshot(true, false);
  expect(managementToolNames.has("external_agent")).toBe(true);
  const turn = createDesktopToolTurn(threadId, managementToolNames, registration.call!);
  const turnId = `turn-${threadId}`;
  turn.bind(turnId);
  const send = {
    threadId,
    turnId,
    callId: "send",
    tool: "external_agent",
    arguments: { action: "send", profileId: profile.id, text: "Check the result" },
  };
  const invoke = (callId: string, args: object) =>
    turn.request({ ...send, callId, arguments: args }, window.signal);
  try {
    const [first, duplicate] = await Promise.all([
      invoke("send", send.arguments),
      invoke("send", send.arguments),
    ]);
    expect(first.success).toBe(true);
    expect(first).toEqual(duplicate);
    expect(show).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        route: { kind: "a2a", workspacePath: path, threadId },
        allowSession: false,
        details: expect.stringContaining("Check the result"),
      }),
    );
    const { delegationId } = JSON.parse(first.contentItems[0].text);
    const scope = { workspacePath: path, parentThreadId: threadId };
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(changed).toHaveBeenCalledWith(scope);
    const summary = await bridge.externalAgentTask({
      ...scope,
      action: "list",
      detailId: delegationId,
    });
    expect(summary.rows).toMatchObject([
      { delegationId, state: "completed", result: { text: "done" } },
    ]);
    const result = await invoke("get", { action: "get", id: delegationId });
    expect(JSON.parse(result.contentItems[0].text)).toMatchObject({
      state: "completed",
      result: { text: "done" },
    });
    await bridge.externalAgentSettings({ action: "toggle", enabled: false });
    expect((await invoke("disabled", send.arguments)).success).toBe(false);
    expect(sent).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledOnce();
  } finally {
    turn.close();
    parent.finish();
  }
});
