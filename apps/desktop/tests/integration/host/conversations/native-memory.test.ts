import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createResourceCommands } from "@host/workspace/resources/resourceCommands.ts";
import { realpath } from "node:fs/promises";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { optInToNativeMemory, readNativeMemory } from "@host/codex/resources/nativeMemory.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "01900000-0000-7000-8000-000000000001";
const config = { config: { features: { memories: false }, memories: null }, origins: {} };
const configRead = "config/read";
const requirementsRead = "configRequirements/read";
const enable = "experimentalFeature/enablement/set";
const start = "thread/start";
const resume = "thread/resume";
const read = "thread/read";

beforeEach(() => {
  vi.mocked(openAppServer).mockReset();
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", "1");
});
afterEach(() => vi.unstubAllEnvs());

async function setup({ ephemeral = false } = {}) {
  const workspace = await realpath(".");
  const receipt = readOnlyReceipt(threadId, workspace);
  const thread = {
    ...receipt.thread,
    ephemeral,
    source: "appServer",
    parentThreadId: null,
    attachedToThreadId: null,
    threadSource: "user",
  };
  const results: Record<string, object> = {
    [configRead]: config,
    [requirementsRead]: { requirements: null },
    [enable]: { enablement: { memories: true } },
    [read]: { thread },
    [start]: { ...receipt, thread },
    [resume]: { ...receipt, thread: { ...thread, turns: [] } },
  };
  const request = vi.fn(async (method: string, _params: object) => {
    if (Object.hasOwn(results, method)) return results[method];
    throw new Error(`Unexpected RPC: ${method}`);
  });
  const close = vi.fn(async () => {});
  const onEvent = vi.fn();
  const options = {
    workspace,
    ephemeral,
    onEvent,
    requireCanonicalWorkspace: true,
    onRecoveryPacket: vi.fn(),
  };
  vi.mocked(openAppServer).mockResolvedValueOnce({ request, close });
  return {
    options,
    results,
    request,
    close,
    thread,
    methods: () => request.mock.calls.map(([m]) => m),
  };
}

test("an opted-in persistent main chat applies only a process default before opening", async () => {
  const f = await setup();
  // The native wire serializes omitted settings as null, including with V2 selected.
  f.results[configRead] = {
    ...config,
    config: {
      ...config.config,
      memories: { version: "v2", use_memories: null, generate_memories: null },
    },
  };
  const session = await openConversation({ ...f.options, agentsConcurrencyLimit: 2 });
  expect(f.methods()).toEqual([configRead, requirementsRead, enable, start]);
  expect(f.request).toHaveBeenCalledWith(
    configRead,
    { cwd: f.options.workspace },
    expect.any(AbortSignal),
  );
  expect(f.request).toHaveBeenCalledWith(
    enable,
    { enablement: { memories: true } },
    expect.any(AbortSignal),
  );
  expect(f.request.mock.lastCall?.[1]).toMatchObject({
    config: { "agents.max_concurrent_threads_per_session": 2 },
  });
  expect(f.options.onEvent.mock.calls).toEqual([[{ type: "thread", threadId }]]);
  await session.close();
});

test.each([undefined, "0", "true"])("the process setting %s is not an opt-in", async (setting) => {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", setting);
  const f = await setup();
  await (await openConversation(f.options)).close();
  expect(f.methods()).toEqual([start]);
});

test.each([
  { requireCanonicalWorkspace: false },
  { onRecoveryPacket: undefined },
  { mode: "full-access" as const },
])("ineligible conversations do not add the native default (%j)", async (options) => {
  const f = await setup();
  if (options.mode === "full-access")
    f.results[start] = {
      ...readOnlyReceipt(threadId, f.options.workspace),
      sandbox: { type: "dangerFullAccess" },
    };
  await (await openConversation({ ...f.options, ...options })).close();
  expect(f.methods()).toEqual([start]);
});

test("ephemeral chat suppresses native use and generation even when shared settings enable them", async () => {
  const f = await setup({ ephemeral: true });
  await (await openConversation(f.options)).close();
  expect(f.methods()).toEqual([start]);
  expect(f.request.mock.lastCall?.[1]).toMatchObject({
    ephemeral: true,
    config: { "memories.use_memories": false, "memories.generate_memories": false },
  });
});

test.each([
  [
    "explicit canonical disable",
    { [configRead]: { ...config, origins: { "features.memories": {} } } },
  ],
  [
    "explicit legacy disable",
    { [configRead]: { ...config, origins: { "features.memory_tool": {} } } },
  ],
  [
    "legacy setting without an origin",
    { [configRead]: { ...config, config: { features: { memories: false, memory_tool: false } } } },
  ],
  [
    "generation disabled",
    {
      [configRead]: {
        ...config,
        config: { ...config.config, memories: { generate_memories: false } },
      },
    },
  ],
  [
    "use disabled",
    {
      [configRead]: { ...config, config: { ...config.config, memories: { use_memories: false } } },
    },
  ],
  [
    "policy disabled",
    { [requirementsRead]: { requirements: { featureRequirements: { memories: false } } } },
  ],
  [
    "legacy policy disabled",
    { [requirementsRead]: { requirements: { featureRequirements: { memory_tool: false } } } },
  ],
  [
    "already enabled by Codex",
    { [configRead]: { ...config, config: { features: { memories: true } } } },
  ],
  ["missing policy receipt", { [requirementsRead]: {} }],
  ["missing config origins", { [configRead]: { config: config.config } }],
])("leaves the engine's config alone: %s", async (_name, results) => {
  const f = await setup();
  Object.assign(f.results, results);
  await (await openConversation(f.options)).close();
  expect(f.methods()).toEqual([configRead, requirementsRead, start]);
});

test.each([undefined, threadId])(
  "memory off overrides environment and prevents preview (%s)",
  async (resumeThreadId) => {
    const f = await setup();
    const session = await openConversation({
      ...f.options,
      resumeThreadId,
      engineOverrides: { native_memory: "off" },
    });
    try {
      expect(f.methods()).toEqual([resumeThreadId ? resume : start]);
      expect(f.request.mock.lastCall?.[1]).toMatchObject({
        config: { "memories.use_memories": false, "memories.generate_memories": false },
      });
      expect(session.readNativeMemory).toBeUndefined();
    } finally {
      await session.close();
    }
  },
);

test("a saved root uses fresh metadata before applying the default", async () => {
  const f = await setup();
  await (await openConversation({ ...f.options, resumeThreadId: threadId })).close();
  expect(f.methods()).toEqual([read, configRead, requirementsRead, enable, resume]);
  expect(f.request).toHaveBeenCalledWith(
    read,
    { threadId, includeTurns: false },
    expect.any(AbortSignal),
  );
});

test.each([
  { archived: true },
  { ephemeral: true },
  { parentThreadId: "parent" },
  { attachedToThreadId: "parent" },
  { source: { subAgent: "memory_consolidation" } },
  { threadSource: "memory_consolidation" },
  { cwd: "elsewhere" },
])("does not opt in a saved chat with ineligible metadata (%j)", async (metadata) => {
  const f = await setup();
  f.results[read] = { thread: { ...f.thread, ...metadata } };
  await (await openConversation({ ...f.options, resumeThreadId: threadId })).close();
  expect(f.methods()).toEqual([read, resume]);
});

test("unconfirmed runtime enablement closes the process without starting a thread", async () => {
  const f = await setup();
  f.results[enable] = { enablement: {} };
  await expect(openConversation(f.options)).rejects.toThrow("未发送消息");
  expect(f.methods()).toEqual([configRead, requirementsRead, enable]);
  expect(f.options.onEvent).not.toHaveBeenCalled();
  expect(f.close).toHaveBeenCalledOnce();
});

test("a local preference requests process memory without relying on the environment", async () => {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const f = await setup();
  await (
    await openConversation({ ...f.options, engineOverrides: { native_memory: "offer" } })
  ).close();
  expect(f.methods()).toEqual([configRead, requirementsRead, enable, start]);
});

test.each(["request-approval", "auto-review"] as const)(
  "explicit local memory is available in %s",
  async (mode) => {
    vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
    const f = await setup();
    f.results[start] = {
      ...f.results[start],
      approvalPolicy: "on-request",
      approvalsReviewer: mode === "request-approval" ? "user" : "auto_review",
      sandbox: {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      },
    };
    await (
      await openConversation({ ...f.options, mode, engineOverrides: { native_memory: "offer" } })
    ).close();
    expect(f.methods()).toEqual([configRead, requirementsRead, enable, start]);
  },
);
test("abandoning a slow memory preflight prevents a late thread receipt from starting more reads", async () => {
  const f = await setup();
  const late = Promise.withResolvers<object>();
  f.request.mockReturnValueOnce(late.promise);
  vi.useFakeTimers();
  try {
    const result = optInToNativeMemory(f.request, f.options.workspace, threadId);
    await vi.advanceTimersByTimeAsync(5001);
    await result;
    late.resolve({ thread: f.thread });
    await vi.waitFor(() =>
      expect(f.request.mock.calls[0]?.at(-1)).toMatchObject({ aborted: true }),
    );
    expect(f.methods()).toEqual([read]);
  } finally {
    vi.useRealTimers();
  }
});

test("reads a bounded native memory projection without mutating the engine", async () => {
  const f = await setup();
  f.results["memory/status"] = { v2Ready: true, v2ConsolidatedThreads: 3 };
  f.results["thread/memory/read"] = { summary: "shared native summary" };
  const result = await readNativeMemory(f.request, threadId);
  expect(result).toEqual({
    state: "available",
    ready: true,
    consolidatedThreads: 3,
    summary: "shared native summary",
  });
  expect(f.methods()).toEqual(["memory/status", "thread/memory/read"]);
  expect(f.methods()).not.toContain(enable);
});

test("does not treat an empty or null summary as disabled memory", async () => {
  const f = await setup();
  f.results["memory/status"] = { v2Ready: false, v2ConsolidatedThreads: 0 };
  f.results["thread/memory/read"] = { summary: null };
  await expect(readNativeMemory(f.request, threadId)).resolves.toMatchObject({
    state: "available",
    ready: false,
    summary: null,
  });
});

test("keeps memory reads safe when an older engine lacks the experimental RPCs", async () => {
  const f = await setup();
  const result = await readNativeMemory(f.request, threadId);
  expect(result).toEqual({ state: "unavailable", summary: null });
  expect(f.methods()).toEqual(["memory/status", "thread/memory/read"]);
});

test("bounds an oversized native summary", async () => {
  const f = await setup();
  f.results["thread/memory/read"] = { summary: "x".repeat(64_001) };
  const result = await readNativeMemory(f.request, threadId);
  expect(result.state).toBe("available");
  expect(result.summary).toHaveLength(64_000);
  expect(result.truncated).toBe(true);
});
test("the preview rejects a different thread and discards late memory after a session switch", async () => {
  const f = await setup();
  const workspacePath = f.options.workspace;
  const tmp = await mkdtemp(join(tmpdir(), "codexbun-memory-"));
  const index = createThreadStore(join(tmp, "store"));
  index.select(workspacePath);
  index.bind(workspacePath, threadId);
  const runtime = createWorkspaceRuntime(async () => [], { onEvent() {} }, undefined, index);
  const resources = createResourceCommands(runtime);
  const signal = new AbortController().signal;
  const session = await openConversation(f.options);
  try {
    runtime.state.session = session;
    const params = { workspacePath, threadId };
    await expect(
      resources.readNativeMemory(
        { ...params, threadId: "01900000-0000-7000-8000-000000000002" },
        signal,
      ),
    ).resolves.toEqual({ state: "inactive", summary: null });
    expect(f.methods()).not.toContain("thread/memory/read");
    const late = Promise.withResolvers<object>();
    f.results["thread/memory/read"] = late.promise;
    const reading = resources.readNativeMemory(params, signal);
    expect(f.request).toHaveBeenCalledWith(
      "thread/memory/read",
      { threadId },
      expect.any(AbortSignal),
    );
    runtime.state.session = undefined;
    late.resolve({ summary: "private" });
    await expect(reading).resolves.toEqual({ state: "inactive", summary: null });
  } finally {
    await session.close();
    await runtime.close();
    await rm(tmp, { recursive: true, force: true });
  }
});
