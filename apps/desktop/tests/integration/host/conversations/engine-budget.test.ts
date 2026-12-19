import { createHash } from "node:crypto";
import { mkdir, writeFile, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { checkSavedBudgetLineage } from "@host/codex/runtime/engineBudget.ts";
import { managedBudgetStore } from "@host/workspace/threads/store/managedBudgetStore.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
beforeEach(() => {
  vi.mocked(openAppServer).mockReset();
});

const threadId = (index: number) => `01900000-0000-7000-8000-${String(index).padStart(12, "0")}`;
const id = threadId(1);
const parent = threadId(2);
const root = threadId(3);
const unverified = "无法确认会话所属的预算根，未发送消息。";
const spawnSource = (parentThreadId: string) => ({
  subAgent: { thread_spawn: { parent_thread_id: parentThreadId } },
});
const readCall = (threadId: string) => ["thread/read", { threadId, includeTurns: false }];

async function setup() {
  const cwd = await realpath(".");
  const receipt = readOnlyReceipt(id, cwd);
  const thread = {
    ...receipt.thread,
    ephemeral: false,
    sessionId: id,
    parentThreadId: null,
    cliVersion: "0.172.0",
    source: "vscode",
    turns: [],
  };
  const request = vi.fn<Awaited<ReturnType<typeof openAppServer>>["request"]>();
  request.mockImplementation(async (method) => {
    if (method === "thread/start" || method === "thread/resume") return { ...receipt, thread };
    throw new Error(`Unexpected request ${method}`);
  });
  const close = vi.fn(async () => {});
  const onEvent = vi.fn();
  vi.mocked(openAppServer).mockResolvedValue({ request, close });
  const options = { workspace: cwd, requireCanonicalWorkspace: true, onEvent };
  return { cwd, receipt, thread, request, close, onEvent, options };
}

test.each([{}, { resumeThreadId: id }, { ephemeral: true }])(
  "unmanaged conversations inherit engine configuration except for ephemeral Memory isolation (%j)",
  async (scope) => {
    const { request, options, receipt, thread } = await setup();
    if ("ephemeral" in scope)
      request.mockResolvedValueOnce({ ...receipt, thread: { ...thread, ephemeral: true } });
    const session = await openConversation({ ...options, ...scope });
    try {
      expect(request.mock.calls.map(([method]) => method)).toEqual([
        "resumeThreadId" in scope ? "thread/resume" : "thread/start",
      ]);
      if ("ephemeral" in scope)
        expect(request.mock.calls[0]?.[1]).toHaveProperty("config", {
          "memories.use_memories": false,
          "memories.generate_memories": false,
        });
      else expect(request.mock.calls[0]?.[1]).not.toHaveProperty("config");
    } finally {
      await session.close();
    }
  },
);

test("resume rejects a mismatched saved ID before passing metadata to the owner", async () => {
  const { thread, options, request, close } = await setup();
  request.mockResolvedValueOnce({ thread: { ...thread, id: root } });
  const checkResumedBudgetOwner = vi.fn();
  await expect(
    openConversation({ ...options, resumeThreadId: id, checkResumedBudgetOwner }),
  ).rejects.toThrow(unverified);
  expect(request).toHaveBeenCalledExactlyOnceWith("thread/read", {
    threadId: id,
    includeTurns: false,
  });
  expect(checkResumedBudgetOwner).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(["marked parent edge", "marked root receipt", "unrelated root"])(
  "metadata-only two-hop traversal respects the durable root marker (%s)",
  async (scenario) => {
    const { thread, options, request, close, onEvent } = await setup();
    const child = { ...thread, parentThreadId: parent, source: spawnSource(parent) };
    const middle = {
      ...thread,
      id: parent,
      sessionId: parent,
      parentThreadId: undefined,
      source: spawnSource(root),
    };
    const top = { ...thread, id: root, sessionId: root };
    request
      .mockResolvedValueOnce({ thread: child })
      .mockResolvedValueOnce({ thread: middle })
      .mockResolvedValueOnce({ thread: top });
    const dir = await mkdtemp(join(tmpdir(), "codexbun-budget-lineage-"));
    try {
      // Check a freshly constructed registry, not live in-memory usage state.
      const markers = join(dir, "managed-rollout-roots");
      await mkdir(markers);
      const marked = scenario !== "unrelated root";
      await writeFile(
        join(
          markers,
          createHash("sha256")
            .update(marked ? root : threadId(4))
            .digest("hex"),
        ),
        "",
      );
      const registry = managedBudgetStore(dir);
      expect(registry.exists()).toBe(true);
      if (marked) {
        close.mockRejectedValueOnce(new Error("raw cleanup path"));
        const opening = openConversation({
          ...options,
          resumeThreadId: id,
          checkResumedBudgetOwner:
            scenario === "marked root receipt"
              ? (receipt) => registry.refuseMarked((receipt as { id: string }).id)
              : registry.checkOwner,
        });
        await expect(opening).rejects.toThrow(/^该会话树使用了共享预算。/u);
        // The fallback source proves the second edge; knowing that its parent
        // is marked is sufficient to deny without opening or reading that root.
        expect(request.mock.calls).toEqual([
          readCall(id),
          readCall(parent),
          ...(scenario === "marked root receipt" ? [readCall(root)] : []),
        ]);
        expect(onEvent).not.toHaveBeenCalled();
        expect(close).toHaveBeenCalledTimes(1);
      } else {
        const recheck = await checkSavedBudgetLineage(request, id, registry.checkOwner);
        await expect(recheck({ ...child, sessionId: root })).resolves.toBeUndefined();
        await expect(
          recheck({ ...child, parentThreadId: root, source: spawnSource(root), sessionId: root }),
        ).rejects.toThrow(unverified);
        expect(request.mock.calls).toEqual([readCall(id), readCall(parent), readCall(root)]);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test.each([
  { parentThreadId: parent, source: spawnSource(root) },
  { parentThreadId: null, source: { subAgent: "review" } },
  { parentThreadId: parent, source: "vscode" },
  { parentThreadId: null, source: "unknown" },
  { parentThreadId: undefined, source: "vscode" },
  { parentThreadId: id, source: spawnSource(id) },
])("contradictory or missing lineage fails closed without a resume (%j)", async (fields) => {
  const { thread, request, close, options, onEvent } = await setup();
  request.mockResolvedValueOnce({ thread: { ...thread, ...fields } });
  const checkResumedBudgetOwner = vi.fn();
  await expect(
    openConversation({ ...options, resumeThreadId: id, checkResumedBudgetOwner }),
  ).rejects.toThrow(unverified);
  expect(request.mock.calls).toEqual([readCall(id)]);
  expect(checkResumedBudgetOwner).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  expect(onEvent).not.toHaveBeenCalled();
});

test("an ancestor read failure retains only the sanitized error, even if cleanup fails", async () => {
  const { thread, options, request, close, onEvent } = await setup();
  const child = { ...thread, parentThreadId: parent, source: spawnSource(parent) };
  request
    .mockResolvedValueOnce({ thread: child })
    .mockRejectedValueOnce(new Error("raw transcript"));
  close.mockRejectedValueOnce(new Error("raw cleanup path"));
  const checkResumedBudgetOwner = vi.fn();
  const opening = openConversation({ ...options, resumeThreadId: id, checkResumedBudgetOwner });
  await expect(opening).rejects.toHaveProperty("message", unverified);
  await expect(opening).rejects.not.toHaveProperty("cause");
  expect(request.mock.calls).toEqual([readCall(id), readCall(parent)]);
  expect(checkResumedBudgetOwner).toHaveBeenCalledExactlyOnceWith({
    id,
    sessionId: id,
    parentThreadId: parent,
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(onEvent).not.toHaveBeenCalled();
});

test.each(["cycle", "over budget"])("a %s ancestry is bounded and never resumed", async (kind) => {
  const { thread, options, request } = await setup();
  const reads = kind === "cycle" ? 2 : 16;
  for (let i = 1; i <= reads; i++) {
    const ancestorId = threadId(i);
    const edge = kind === "cycle" && i === reads ? id : threadId(i + 1);
    const node = {
      ...thread,
      id: ancestorId,
      sessionId: ancestorId,
      parentThreadId: edge,
      source: spawnSource(edge),
    };
    request.mockResolvedValueOnce({ thread: node });
  }
  await expect(
    openConversation({ ...options, resumeThreadId: id, checkResumedBudgetOwner: vi.fn() }),
  ).rejects.toThrow(unverified);
  expect(request.mock.calls).toEqual(
    Array.from({ length: reads }, (_, i) => readCall(threadId(i + 1))),
  );
});

test("a stored non-self sessionId cannot contradict the traced root", async () => {
  const { thread, options, request } = await setup();
  const child = { ...thread, parentThreadId: parent, source: spawnSource(parent), sessionId: root };
  const top = { ...thread, id: parent, sessionId: parent };
  request.mockResolvedValueOnce({ thread: child }).mockResolvedValueOnce({ thread: top });
  await expect(
    openConversation({ ...options, resumeThreadId: id, checkResumedBudgetOwner: vi.fn() }),
  ).rejects.toThrow(unverified);
  expect(request.mock.calls).toEqual([readCall(id), readCall(parent)]);
});

test("a guarded resume rejection does not expose the engine diagnostics", async () => {
  const { thread, options, request, onEvent } = await setup();
  request.mockResolvedValueOnce({ thread }).mockRejectedValueOnce(new Error("raw rollout path"));
  const opening = openConversation({
    ...options,
    resumeThreadId: id,
    checkResumedBudgetOwner: vi.fn(),
  });
  await expect(opening).rejects.toHaveProperty(
    "message",
    "无法恢复预算归属已核验的会话，未发送消息。",
  );
  await expect(opening).rejects.not.toHaveProperty("cause");
  expect(request.mock.calls.map(([method]) => method)).toEqual(["thread/read", "thread/resume"]);
  expect(onEvent).not.toHaveBeenCalled();
});

test.each([
  { receiptKind: "native child", loadedBudgetCheck: false },
  { receiptKind: "ordinary root with changed lineage", loadedBudgetCheck: true },
])(
  "resume does not publish a writable session for a loaded $receiptKind",
  async ({ loadedBudgetCheck }) => {
    const { receipt, thread, options, request, close, onEvent } = await setup();
    const child = { ...thread, parentThreadId: parent, source: spawnSource(parent) };
    const top = { ...thread, id: parent, sessionId: parent };
    // The ordinary root receipt passes the authority guard on its own but
    // contradicts the saved child's parent. The native child fails at the guard.
    const loaded = loadedBudgetCheck
      ? thread
      : { ...child, parentThreadId: root, source: spawnSource(root), sessionId: root };
    request
      .mockResolvedValueOnce({ thread: child })
      .mockResolvedValueOnce({ thread: top })
      .mockResolvedValueOnce({ ...receipt, thread: loaded });
    const checkResumedBudgetOwner = vi.fn();
    await expect(
      openConversation({ ...options, resumeThreadId: id, checkResumedBudgetOwner }),
    ).rejects.toThrow(
      loadedBudgetCheck
        ? unverified
        : /无法确认独立主会话权限；子代理或附属会话不能作为主会话执行。/u,
    );
    expect(checkResumedBudgetOwner.mock.calls).toEqual([
      [{ id, sessionId: id, parentThreadId: parent }],
      [{ id: parent, sessionId: parent, parentThreadId: null }],
      ...(loadedBudgetCheck ? [[{ id, sessionId: id, parentThreadId: null }]] : []),
    ]);
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "thread/read",
      "thread/read",
      "thread/resume",
    ]);
    expect(request.mock.calls[2]?.[1]).not.toHaveProperty("config");
    expect(close).toHaveBeenCalledTimes(1);
    expect(onEvent).not.toHaveBeenCalled();
  },
);
