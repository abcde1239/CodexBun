import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import type { Packet } from "@host/codex/client/appServer.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({
  spawn,
  execFile: (
    _binary: string,
    _args: string[],
    _options: object,
    done: (err: null, result: { stdout: string }) => void,
  ) => done(null, { stdout: "codex-cli 0.172.0" }),
}));

const reviewThreadId = "c6f0dee2-4a5a-4f39-9916-bc96e102dff7";
const turnId = "review-turn";
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.resetAllMocks();
});

async function setup() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-review-")));
  const workspacePath = join(root, "project");
  const otherPath = join(root, "other");
  mkdirSync(workspacePath);
  mkdirSync(otherPath);
  const store = createThreadStore(join(root, "index"));
  store.registerMobileProject(otherPath);
  const onDetachedReviewEvent = vi.fn();
  const mainEvents = vi.fn();
  const worktreeRecovery = { enter: vi.fn(), leave: vi.fn(), enroll: vi.fn() };
  const host = createConcurrentWindowWorkspace(
    async () => [workspacePath],
    { binary: join(root, "codex.exe"), onEvent: vi.fn(), onDetachedReviewEvent, worktreeRecovery },
    mainEvents,
    store,
  );
  cleanup = async () => {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  };
  await host.selectWorkspace();
  await host.getConversationHistory({ workspacePath });
  worktreeRecovery.leave.mockClear();
  const input = {
    workspacePath,
    originThreadId: null,
    target: { type: "uncommittedChanges" },
  } as const;
  return { host, store, input, onDetachedReviewEvent, mainEvents, otherPath, worktreeRecovery };
}

test("project review gates both read-only starts before launching an engine and survives a project switch", async () => {
  const { host, store, input, otherPath } = await setup();
  const { workspacePath } = input;
  expect(host.getProjectReviewSettings({ workspacePath }).reviewEnabled).toBe(true);
  host.setProjectReviewSetting({ workspacePath, setting: "reviewEnabled", enabled: false });
  expect(() => host.startDetachedReview(input)).toThrow("关闭代码审查");
  expect(() =>
    host.submitMessage({
      workspacePath,
      requestId: "inline-review",
      text: "review",
      permissionMode: "read-only",
      options: { review: input.target },
    }),
  ).toThrow("关闭代码审查");
  expect(spawn).not.toHaveBeenCalled();
  expect(store.getProjectReviewSettings(otherPath).reviewEnabled).toBe(true);
  expect(store.getProjectReviewSettings(workspacePath).navigationEnabled).toBe(true);
  expect(() =>
    host.setProjectReviewSetting({
      workspacePath: otherPath,
      setting: "reviewEnabled",
      enabled: false,
    }),
  ).toThrow();
  host.setProjectReviewSetting({ workspacePath, setting: "navigationEnabled", enabled: false });
  const query = {
    workspacePath,
    path: "example.ts",
    action: "definition",
    line: 1,
    column: 1,
    lineText: "value",
  } as const;
  await expect(host.navigateReviewSymbol(query)).rejects.toThrow("关闭代码导航");
  await host.openSavedProject({ workspacePath: otherPath, threadId: null });
  await expect(host.navigateReviewSymbol(query)).rejects.toThrow("已切换");
  expect(host.getProjectReviewSettings({ workspacePath: otherPath }).reviewEnabled).toBe(true);
  await host.openSavedProject({ workspacePath, threadId: null });
  expect(host.getProjectReviewSettings({ workspacePath }).reviewEnabled).toBe(false);
});

function engine(workspacePath: string) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const closed = vi.fn();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    kill: () => child.emit("close"),
  });
  child.once("close", closed);
  stdin.once("end", () => child.emit("close"));
  spawn.mockReturnValueOnce(child);
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const packets: Packet[] = [];
  createInterface({ input: stdin }).on("line", (line) => {
    const packet: Packet = JSON.parse(line);
    packets.push(packet);
    if (packet.method === "initialize" || packet.method === "config/read")
      send({ id: packet.id, result: {} });
  });
  const threadReceipt = readOnlyReceipt(reviewThreadId, workspacePath);
  const started = { ...threadReceipt, thread: { ...threadReceipt.thread, ephemeral: false } };
  async function request(method: string) {
    await vi.waitFor(() => expect(packets.some((row) => row.method === method)).toBe(true));
    return packets.find((row) => row.method === method)!;
  }
  async function reply(method: string, result: Packet["result"]) {
    send({ id: (await request(method)).id, result });
  }
  function result(text: string, thread: string, turn: string) {
    send({
      method: "item/completed",
      params: {
        threadId: thread,
        turnId: turn,
        item: { type: "exitedReviewMode", id: "result", review: text },
      },
    });
  }
  return { closed, packets, reply, request, result, send, started };
}

test("routes a verified review to its own saved thread and declines mutation approvals on stdio", async () => {
  const { host, store, input, onDetachedReviewEvent, mainEvents, otherPath, worktreeRecovery } =
    await setup();
  const app = engine(input.workspacePath);
  const receipt = host.startDetachedReview(input);
  expect((await app.request("thread/start")).params).toMatchObject({
    cwd: input.workspacePath,
    sandbox: "read-only",
    approvalPolicy: "never",
    approvalsReviewer: "user",
    ephemeral: false,
  });
  expect(
    worktreeRecovery.enter.mock.calls.filter(([path]) => path === input.workspacePath),
  ).toHaveLength(2);
  await app.reply("thread/start", app.started);
  expect((await app.request("review/start")).params).toEqual({
    threadId: reviewThreadId,
    delivery: "inline",
    target: input.target,
  });
  expect(store.projectThreads(input.workspacePath).threads).toEqual([]);
  app.result("wrong thread", "foreign-thread", turnId);
  app.result("wrong turn", reviewThreadId, "foreign-turn");
  app.result("verified findings", reviewThreadId, turnId);
  for (const [id, method] of [
    ["command", "item/commandExecution/requestApproval"],
    ["file", "item/fileChange/requestApproval"],
    ["permissions", "item/permissions/requestApproval"],
  ])
    app.send({ id, method, params: { threadId: reviewThreadId, turnId } });
  expect(onDetachedReviewEvent).not.toHaveBeenCalled();
  await app.reply("review/start", { reviewThreadId, turn: { id: turnId } });
  const identity = await receipt;
  expect(identity).toEqual({
    workspacePath: input.workspacePath,
    originThreadId: null,
    reviewThreadId,
    turnId,
    requestId: expect.any(String),
  });
  expect(store.projectThreads(input.workspacePath).activeThreadId).toBeNull();
  expect(mainEvents).not.toHaveBeenCalled();
  expect(app.packets).toEqual(
    expect.arrayContaining([
      { id: "command", result: { decision: "decline" } },
      { id: "file", result: { decision: "decline" } },
      { id: "permissions", result: { permissions: {}, scope: "turn" } },
    ]),
  );
  await host.activateWorkspaceThread({
    workspacePath: input.workspacePath,
    threadId: reviewThreadId,
  });
  const [live] = await host.getConversationHistory({ workspacePath: input.workspacePath });
  expect(live).toMatchObject({
    threadId: reviewThreadId,
    turnId,
    liveReviewRequestId: identity.requestId,
    events: [expect.objectContaining({ text: "verified findings" })],
  });
  expect(() =>
    host.submitMessage({
      ...input,
      requestId: "other",
      text: "another turn",
      expectedThreadId: reviewThreadId,
    }),
  ).toThrow("独立审查正在运行");
  await host.openSavedProject({ workspacePath: otherPath, threadId: null });
  expect(app.closed).not.toHaveBeenCalled();
  // Navigation retires the previous lane in the background. Its lease outlives cleanup.
  await vi.waitFor(() =>
    expect(worktreeRecovery.leave).toHaveBeenCalledExactlyOnceWith(input.workspacePath),
  );
  app.send({
    method: "turn/completed",
    params: { threadId: reviewThreadId, turn: { id: turnId, status: "completed" } },
  });
  await vi.waitFor(() =>
    expect(
      worktreeRecovery.leave.mock.calls.filter(([path]) => path === input.workspacePath),
    ).toHaveLength(2),
  );
  expect(app.closed).toHaveBeenCalledOnce();
  expect(worktreeRecovery.leave.mock.invocationCallOrder[1]).toBeGreaterThan(
    app.closed.mock.invocationCallOrder[0]!,
  );
  expect(onDetachedReviewEvent.mock.calls.map(([notice]) => notice.event.type)).toEqual([
    "turn",
    "toolDetail",
    "completed",
  ]);
  expect(onDetachedReviewEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      requestId: identity.requestId,
      detachedReview: expect.objectContaining({
        threadId: reviewThreadId,
        turnId,
        status: "completed",
      }),
    }),
  );
});

test.each(["network", "approval", "ephemeral", "thread", "turn", "origin"])(
  "rejects an invalid %s receipt or origin without publishing a review",
  async (failure) => {
    const { host, input, store, onDetachedReviewEvent, worktreeRecovery } = await setup();
    if (failure === "origin") {
      expect(() => host.startDetachedReview({ ...input, originThreadId: reviewThreadId })).toThrow(
        "原会话已切换",
      );
      expect(spawn).not.toHaveBeenCalled();
      return;
    }
    const app = engine(input.workspacePath);
    const receipt = expect(host.startDetachedReview(input)).rejects.toThrow();
    await app.reply("thread/start", {
      ...app.started,
      thread: { ...app.started.thread, ephemeral: failure === "ephemeral" },
      sandbox: { type: "readOnly", networkAccess: failure === "network" },
      approvalPolicy: failure === "approval" ? "on-request" : "never",
    });
    if (failure === "thread" || failure === "turn") {
      app.result("unconfirmed finding", reviewThreadId, turnId);
      await app.reply("review/start", {
        reviewThreadId: failure === "thread" ? "foreign-thread" : reviewThreadId,
        turn: { id: failure === "turn" ? " " : turnId },
      });
    }
    await receipt;
    await vi.waitFor(() =>
      expect(worktreeRecovery.leave).toHaveBeenCalledExactlyOnceWith(input.workspacePath),
    );
    expect(app.closed).toHaveBeenCalledOnce();
    expect(onDetachedReviewEvent).not.toHaveBeenCalled();
    expect(store.projectThreads(input.workspacePath).threads).toEqual([]);
    if (["network", "approval", "ephemeral"].includes(failure))
      expect(app.packets.some(({ method }) => method === "review/start")).toBe(false);
  },
);

test("a setting disabled during engine startup prevents dispatch of review/start", async () => {
  const { host, input, store } = await setup();
  const app = engine(input.workspacePath);
  const rejected = expect(host.startDetachedReview(input)).rejects.toThrow("关闭代码审查");
  await app.request("thread/start");
  store.setProjectReviewSetting({
    workspacePath: input.workspacePath,
    setting: "reviewEnabled",
    enabled: false,
  });
  await app.reply("thread/start", app.started);
  await rejected;
  expect(app.packets.some((packet) => packet.method === "review/start")).toBe(false);
});

test("a project switch during startup releases the review lease without dispatching review/start", async () => {
  const { host, input, otherPath, worktreeRecovery } = await setup();
  const app = engine(input.workspacePath);
  const receipt = expect(host.startDetachedReview(input)).rejects.toThrow();
  await app.request("thread/start");
  await host.openSavedProject({ workspacePath: otherPath, threadId: null });
  // Navigation retires the previous lane in the background. Its lease outlives cleanup.
  await vi.waitFor(() =>
    expect(worktreeRecovery.leave).toHaveBeenCalledExactlyOnceWith(input.workspacePath),
  );
  await app.reply("thread/start", app.started);
  await receipt;
  await vi.waitFor(() =>
    expect(
      worktreeRecovery.leave.mock.calls.filter(([path]) => path === input.workspacePath),
    ).toHaveLength(2),
  );
  expect(app.closed).toHaveBeenCalledOnce();
  expect(app.packets.some(({ method }) => method === "review/start")).toBe(false);
});

test("window close shuts down the detached transport before releasing its lease", async () => {
  const { host, input, worktreeRecovery, onDetachedReviewEvent } = await setup();
  const app = engine(input.workspacePath);
  const receipt = host.startDetachedReview(input);
  await app.reply("thread/start", app.started);
  await app.reply("review/start", { reviewThreadId, turn: { id: turnId } });
  await receipt;
  await host.close();
  expect(app.closed).toHaveBeenCalledOnce();
  expect(worktreeRecovery.leave).toHaveBeenCalledTimes(2);
  expect(worktreeRecovery.leave.mock.invocationCallOrder[1]).toBeGreaterThan(
    app.closed.mock.invocationCallOrder[0]!,
  );
  expect(onDetachedReviewEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      event: expect.objectContaining({ type: "error" }),
      detachedReview: expect.objectContaining({ threadId: reviewThreadId, turnId }),
    }),
  );
});
