import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { openConversation } from "@host/codex/client/conversation.ts";
import { unavailableDesktopTool } from "@host/codex/turns/desktopToolProtocol.ts";
import type { ConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile: vi.fn() }));
const cwd = realpathSync.native(process.cwd());
const threadId = "00000000-0000-7000-8000-000000000001";
const childId = "00000000-0000-7000-8000-000000000002";
const turnId = "owned-turn";
const scope = { threadId, turnId };
const base = readOnlyReceipt(threadId, cwd);
const method = {
  tool: "item/tool/call",
  command: "item/commandExecution/requestApproval",
  file: "item/fileChange/requestApproval",
  permissions: "item/permissions/requestApproval",
  elicitation: "mcpServer/elicitation/request",
  question: "item/tool/requestUserInput",
};

type Reply = { id: string; result?: unknown; error?: unknown };
function peer(receipt: object, read?: (method: string, params: Record<string, unknown>) => object) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  stdin.once("end", () => child.emit("close"));
  spawn.mockReturnValueOnce(child);
  const replies = new Map<string, Reply>();
  const methods: string[] = [];
  const started = Promise.withResolvers<number>();
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (!packet.method) {
      replies.set(packet.id, packet);
      return;
    }
    methods.push(packet.method);
    if (packet.method === "turn/start") {
      started.resolve(packet.id);
      return;
    }
    if (typeof packet.id !== "number") return;
    const result =
      packet.method === "thread/start" || packet.method === "thread/resume"
        ? receipt
        : packet.method === "config/read"
          ? { config: {} }
          : (read?.(packet.method, packet.params) ?? {});
    send({ id: packet.id, result });
  });
  return { methods, replies, send, started: started.promise };
}

const decline = { decision: "decline" };

test("child, unknown and wrong-turn operations cannot borrow host grants; the same live parent can still use them", async () => {
  const engine = peer({ ...base, approvalPolicy: "on-request" }); // Windows may narrow workspace-write to read-only.
  const onEvent = vi.fn<(event: ConversationEvent) => void>();
  const runTool = vi.fn(async () => "owned result");
  const confirm = vi.fn(async () => true);
  const desktopConsent = vi.fn(async () => true);
  const session = await openConversation({
    workspace: cwd,
    binary: resolve("fixture-codex.exe"),
    mode: "request-approval",
    onEvent,
    enableFileApprovals: true,
    enableDefaultQuestions: () => true,
    desktopTools: {
      specs: [
        {
          name: "fixture_tool",
          description: "A test-only host tool",
          inputSchema: { type: "object" },
        },
      ],
      call: runTool,
    },
    commandConsent: confirm,
    desktopConsent,
  });
  try {
    const execution = session.sendMessage("test only");
    void execution.catch(() => {});
    const start = await engine.started;
    const request = (id: string, wireMethod: string, params: object) =>
      engine.send({ id, method: wireMethod, params });
    const args = { ...scope, callId: "shared-call", tool: "fixture_tool", arguments: {} };
    const command = { ...scope, itemId: "same-item", command: "fixture-only", cwd };
    // Before the real turn receipt, an unrelated thread cannot reserve the host's tool slots.
    for (let i = 0; i < 17; i++)
      request(`child-tool-${i}`, method.tool, { ...args, threadId: childId });
    request("owner-tool", method.tool, args);
    request("child-command", method.command, { ...command, threadId: childId });
    request("owner-command", method.command, command);
    await vi.waitFor(() => expect(engine.replies.size).toBe(18));
    expect(engine.replies.get("child-tool-16")?.result).toEqual(unavailableDesktopTool);
    expect(engine.replies.get("child-command")?.result).toEqual(decline);
    expect(runTool).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    engine.send({ id: start, result: { turn: { id: turnId } } });
    await vi.waitFor(() =>
      expect(engine.replies.get("owner-command")?.result).toEqual({ decision: "accept" }),
    );
    expect(engine.replies.get("owner-tool")?.result).toMatchObject({ success: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(runTool).toHaveBeenCalledTimes(1);

    const patch = {
      ...scope,
      itemId: "file",
      changes: [{ path: "approved.txt", kind: { type: "add" }, diff: "known\n" }],
    };
    engine.send({ method: "item/fileChange/patchUpdated", params: patch });
    request("child-file", method.file, { ...scope, itemId: patch.itemId, threadId: childId });
    request("missing-owner", method.file, { turnId, itemId: patch.itemId });
    request("wrong-turn", method.tool, { ...args, turnId: "different-turn" });
    request("child-elicitation", method.elicitation, { ...scope, threadId: childId });
    request("child-question", method.question, { ...scope, threadId: childId });
    request("child-permissions", method.permissions, {
      ...scope,
      threadId: childId,
      permissions: { network: { enabled: true } },
    });
    request("root-grant", method.file, { ...scope, itemId: patch.itemId, grantRoot: cwd });
    request("owner-file", method.file, { ...scope, itemId: patch.itemId });
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: "fileApprovalRequested" }),
      ),
    );
    for (const id of ["child-file", "missing-owner", "root-grant"])
      expect(engine.replies.get(id)?.result).toEqual(decline);
    expect(engine.replies.get("wrong-turn")?.result).toEqual(unavailableDesktopTool);
    expect(engine.replies.get("child-elicitation")?.result).toMatchObject({ action: "decline" });
    expect(engine.replies.get("child-question")?.error).toMatchObject({ code: -32602 });
    expect(engine.replies.get("child-permissions")?.result).toEqual({
      permissions: {},
      scope: "turn",
    });
    expect(desktopConsent).not.toHaveBeenCalled();
    expect(runTool).toHaveBeenCalledTimes(1);
    const offers = onEvent.mock.calls
      .map(([event]) => event)
      .filter((event) => event.type === "fileApprovalRequested");
    expect(offers).toHaveLength(1);
    const { threadId: approvalThreadId, turnId: approvalTurnId, itemId, approvalKey } = offers[0];
    session.decideFileApproval({
      threadId: approvalThreadId,
      turnId: approvalTurnId,
      itemId,
      approvalKey,
      workspacePath: cwd,
      requestId: "fixture",
      decision: "accept",
    });
    await vi.waitFor(() =>
      expect(engine.replies.get("owner-file")?.result).toEqual({ decision: "accept" }),
    );
    engine.send({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
    await execution;
  } finally {
    await session.close();
  }
});

test.each([
  { source: { subAgent: { thread_spawn: { parent_thread_id: childId } } } },
  { parentThreadId: childId, source: "unknown" },
  { attachedToThreadId: childId, source: "appServer" },
])("denies root-writer binding to a confirmed or conflicted descendant: %j", async (ancestry) => {
  const engine = peer({ ...base, thread: { ...base.thread, ...ancestry } });
  await expect(
    openConversation({
      workspace: cwd,
      onEvent: vi.fn(),
      resumeThreadId: threadId,
      binary: resolve("fixture-codex.exe"),
    }),
  ).rejects.toThrow("子代理或附属会话");
  expect(engine.methods).toContain("thread/resume");
  expect(engine.methods).not.toContain("turn/start");
});

test.each([undefined, "appServer", "unknown", { custom: "fixture-provider" }])(
  "preserves ordinary resume authority for protocol source %j",
  async (source) => {
    peer({ ...base, thread: { ...base.thread, parentThreadId: null, source, turns: [] } });
    const session = await openConversation({
      workspace: cwd,
      onEvent: vi.fn(),
      resumeThreadId: threadId,
      binary: resolve("fixture-codex.exe"),
    });
    try {
      expect(session.threadId).toBe(threadId);
    } finally {
      await session.close();
    }
  },
);

function v1ContinuationPeer(attachedToThreadId?: string) {
  const parent = { ...base.thread, ephemeral: false, source: "cli", parentThreadId: null };
  const child = {
    id: childId,
    cwd,
    ephemeral: false,
    parentThreadId: threadId,
    source: { subAgent: { thread_spawn: { parent_thread_id: threadId } } },
    turns: [],
  };
  const spawnItem = {
    type: "collabAgentToolCall",
    id: "spawn",
    tool: "spawnAgent",
    status: "completed",
    senderThreadId: threadId,
    receiverThreadIds: [childId],
  };
  const read = (method: string) =>
    method === "thread/read"
      ? {
          thread: {
            ...parent,
            turns: [{ id: "spawn-turn", status: "completed", items: [spawnItem] }],
          },
        }
      : {};
  return peer({ ...base, thread: child }, (method, params) =>
    method === "thread/list"
      ? {
          data: [
            params.includedThreadIds instanceof Array && params.includedThreadIds[0] === childId
              ? { ...child, ...(attachedToThreadId && { attachedToThreadId }) }
              : parent,
          ],
        }
      : read(method),
  );
}

function childContinuation(isCurrent: () => boolean) {
  return { threadId: childId, parentThreadId: threadId, isCurrent, boundParentIds: [threadId] };
}

test("a fresh V1 writer refuses a list attachment omitted by the resume receipt", async () => {
  const engine = v1ContinuationPeer(threadId);
  const onEvent = vi.fn();
  const opening = openConversation({
    workspace: cwd,
    binary: resolve("fixture-codex.exe"),
    resumeThreadId: childId,
    onEvent,
    nativeChildContinuation: childContinuation(() => true),
  }).then((session) => session.close()); // Do not leak the peer if a regression admits the writer.
  await expect(opening).rejects.toThrow("父线程归属");
  expect(engine.methods).toContain("thread/resume");
  expect(engine.methods).toContain("thread/list");
  expect(engine.methods).not.toContain("turn/start");
  expect(onEvent).not.toHaveBeenCalled();
});

test("a verified V1 explicit continuation stays read-only and receives no ambient host grants", async () => {
  const engine = v1ContinuationPeer();
  const onEvent = vi.fn<(event: ConversationEvent) => void>();
  let current = true;
  const runTool = vi.fn(async () => "not authorized on a child");
  const session = await openConversation({
    workspace: cwd,
    binary: resolve("fixture-codex.exe"),
    resumeThreadId: childId,
    onEvent,
    nativeChildContinuation: childContinuation(() => current),
    enableFileApprovals: true,
    enableDefaultQuestions: () => true,
    desktopTools: {
      specs: [
        {
          name: "fixture_tool",
          description: "Test-only host tool",
          inputSchema: { type: "object" },
        },
      ],
      call: runTool,
    },
  });
  try {
    const execution = session.sendMessage("explicit continuation");
    void execution.catch(() => {});
    const id = await engine.started;
    const route = { threadId: childId, turnId };
    engine.send({ id, result: { turn: { id: turnId } } });
    await vi.waitFor(() =>
      expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ type: "turn", ...route })),
    );
    engine.send({
      id: "fixture-tool",
      method: method.tool,
      params: { ...route, callId: "test", tool: "fixture_tool", arguments: {} },
    });
    engine.send({
      method: "item/fileChange/patchUpdated",
      params: {
        ...route,
        itemId: "file",
        changes: [{ path: "fixture.txt", kind: { type: "add" }, diff: "fixture\n" }],
      },
    });
    engine.send({
      id: "child-own-file",
      method: method.file,
      params: { ...route, itemId: "file" },
    });
    await vi.waitFor(() => expect(engine.replies.get("child-own-file")?.result).toEqual(decline));
    expect(engine.replies.get("fixture-tool")?.result).toEqual(unavailableDesktopTool);
    expect(onEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "fileApprovalRequested" }),
    );
    expect(runTool).not.toHaveBeenCalled();
    engine.send({
      method: "turn/completed",
      params: { threadId: childId, turn: { id: turnId, status: "completed" } },
    });
    await execution;
    current = false;
    await expect(session.sendMessage("ambient continuation")).rejects.toThrow("明确选择");
    expect(engine.methods.filter((method) => method === "turn/start")).toHaveLength(1);
  } finally {
    await session.close();
  }
});
