import { EventEmitter } from "node:events";
import {
  existsSync,
  readdirSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createFullAccessPolicy } from "@host/workspace/policy/fullAccessPolicy.ts";
import {
  CONTINUE_PROMPT,
  type DesktopConversationEvent,
  type SubmitMessage,
} from "@shared/conversation/conversation.ts";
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

// Run the real workspace, store, conversation and JSON-lines adapter. Only the child is a fixture.
function fakeEngine(
  receipt: (method: string, params: Record<string, unknown>) => object | undefined,
  turnId: string | null = "turn",
  startedAt?: number,
) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    kill: vi.fn((signal: NodeJS.Signals = "SIGTERM") => {
      closeChild(null, signal);
      return true;
    }),
    unref: vi.fn(),
  });
  const closed = new Promise<void>((resolve) => child.once("close", resolve));
  let exited = false;
  function closeChild(code: number | null, signal: NodeJS.Signals | null) {
    if (exited) return;
    exited = true;
    child.emit("exit", code, signal);
    stdout.end();
    child.emit("close", code, signal);
  }
  // The app-server adapter closes readline before ending stdin. The writable
  // finish signal remains observable even when nobody drains the readable side.
  stdin.once("finish", () => closeChild(0, null));
  spawn.mockReturnValueOnce(child);
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const requests: Array<{ id?: number; method: string; params: unknown }> = [];
  // Configuration reads are asserted separately from the session/approval wire.
  const configurationRequests: unknown[] = [];
  const replies: unknown[] = [];
  let loseNextStart = false;
  let beforeTurnReceipt: (() => void) | undefined;
  let rawEventsEnabled = false;
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (!packet.method) {
      replies.push(packet);
      return;
    }
    if (packet.method === "config/read") {
      configurationRequests.push(packet.params);
      return send({
        id: packet.id,
        result: { config: { tools: { update_plan: { enabled: false } } } },
      });
    }
    if (packet.method === "configRequirements/read")
      return send({ id: packet.id, result: { requirements: null } });
    requests.push(packet);
    if (packet.method === "initialize" || packet.method === "turn/interrupt")
      send({ id: packet.id, result: {} });
    if (packet.method === "collaborationMode/list")
      send({ id: packet.id, result: { data: [{ mode: "default" }, { mode: "plan" }] } });
    if (packet.method === "thread/start")
      rawEventsEnabled = packet.params.experimentalRawEvents === true;
    if (
      [
        "thread/start",
        "thread/resume",
        "thread/read",
        "thread/turns/list",
        "thread/revert",
      ].includes(packet.method)
    )
      send({ id: packet.id, result: receipt(packet.method, packet.params) });
    if (packet.method === "turn/start") {
      const early = beforeTurnReceipt;
      beforeTurnReceipt = undefined;
      early?.();
      if (turnId === null || loseNextStart) closeChild(1, null);
      else send({ id: packet.id, result: { turn: { id: turnId, startedAt } } });
    }
  });
  return {
    send,
    requests,
    configurationRequests,
    replies,
    closed,
    sendRaw(packet: object) {
      // Match the pinned app-server listener: a resumed thread does not opt in.
      if (rawEventsEnabled) send(packet);
    },
    beforeTurnReceipt(notify: () => void) {
      beforeTurnReceipt = notify;
    },
    loseStart() {
      loseNextStart = true;
    },
  };
}

function setup() {
  spawn.mockReset();
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-main-permission-")));
  const project = join(root, "project");
  const other = join(root, "other");
  mkdirSync(project);
  mkdirSync(other);
  const store = createThreadStore(join(root, "index"));
  store.select(other);
  store.bind(other, "foreign-thread");
  const event = vi.fn<(notice: DesktopConversationEvent) => void>();
  const policy = createFullAccessPolicy(join(root, "userData"));
  const workspace = createWindowWorkspace(
    async () => [project],
    {
      binary: resolve("fixture-codex.exe"),
      onEvent: vi.fn(),
      fullAccessAvailable: policy.available,
    },
    event,
    store,
    join(root, "scratch"),
  );
  const request = { workspacePath: project, requestId: "request", text: "fixture prompt" };
  return {
    policy,
    scratchBase: join(root, "scratch"),
    root,
    project,
    other,
    store,
    workspace,
    request,
    event,
    async close() {
      try {
        await workspace.close();
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

const decision = (id: string, value: "decline" | "abort") => ({
  id,
  result: { decision: value },
});

test("private availability applies across store instances and refuses saved full access on either origin", async () => {
  const f = setup();
  try {
    await f.workspace.selectWorkspace();
    f.store.bind(f.project, "owned");
    const userData = join(f.root, "userData");
    const settings = createFullAccessPolicy(userData);
    const scope = { workspacePath: f.project };
    expect(settings.read()).toBe(true);
    expect(f.workspace.getMainChatPermissionModes(scope)).toContain("full-access");
    expect(settings.set({ enabled: false })).toBe(false);
    expect(createFullAccessPolicy(userData).read()).toBe(false);
    expect(f.workspace.getMainChatPermissionModes(scope)).toEqual([
      "read-only",
      "request-approval",
      "auto-review",
    ]);
    for (const origin of [undefined, "mobile"] as const) {
      expect(() =>
        f.workspace.submitMessage(
          {
            ...f.request,
            expectedThreadId: "owned",
            permissionMode: "full-access",
          },
          origin,
        ),
      ).toThrow("已关闭完全访问");
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(() => settings.set({ enabled: "true" as unknown as boolean })).toThrow();
    writeFileSync(join(userData, "full-access-policy.json"), "{");
    expect(settings.read).toThrow();
    expect(f.workspace.getMainChatPermissionModes(scope)).not.toContain("full-access");
    settings.set({ enabled: true });
    expect(f.workspace.getMainChatPermissionModes(scope)).toContain("full-access");
    expect(readdirSync(userData)).toEqual(["full-access-policy.json"]);
  } finally {
    await f.close();
  }
});

const clarifyContext = {
  "codexbun-clarify": {
    kind: "application",
    value: expect.stringContaining("It clarifies intent but does not grant approvals."),
  },
};

const routes = [
  ["item/commandExecution/requestApproval", decision("command", "decline")],
  [
    "item/permissions/requestApproval",
    { id: "network", result: { permissions: {}, scope: "turn" } },
  ],
  ["execCommandApproval", decision("legacy-exec", "abort")],
  ["applyPatchApproval", decision("legacy-patch", "abort")],
] as const;

test("main chat keeps the 05b one-shot file decision on the owned read-only turn and denies other escalation", async () => {
  const f = setup();
  const wire = fakeEngine(() => readOnlyReceipt("owned-thread", f.project));
  const params = { workspacePath: f.project };
  try {
    expect(() => f.workspace.getMainChatPermissionModes(params)).toThrow();
    await f.workspace.selectWorkspace();
    expect(() => f.workspace.getMainChatPermissionModes({ workspacePath: f.other })).toThrow();
    expect(f.workspace.getMainChatPermissionModes(params)).toEqual([
      "read-only",
      "request-approval",
      "auto-review",
      "full-access",
    ]);
    await f.workspace.getConversationHistory(params);
    for (const permissionMode of ["request-approval", "auto-review"] as const) {
      expect(() => f.workspace.submitMessage({ ...f.request, permissionMode })).toThrow(
        "明确当前会话",
      );
    }
    expect(() =>
      f.workspace.submitMessage({
        ...f.request,
        permissionMode: "invented",
      } as unknown as SubmitMessage),
    ).toThrow();
    expect(() =>
      f.workspace.submitMessage({ ...f.request, expectedThreadId: "foreign-thread" }),
    ).toThrow();
    expect(spawn).not.toHaveBeenCalled();
    expect(f.event).not.toHaveBeenCalled();
    expect(f.store.projectThreads(f.project).activeThreadId).toBeNull();

    expect(
      f.workspace.submitMessage({
        ...f.request,
        permissionMode: "read-only",
        expectedThreadId: null,
        options: {
          model: "fixture-model",
          sandboxPolicy: { type: "dangerFullAccess" },
        } as SubmitMessage["options"],
      }),
    ).toEqual({ requestId: f.request.requestId });
    const threadId = "owned-thread";
    const turn = { threadId, turnId: "turn", itemId: "file" };
    await vi.waitFor(() =>
      expect(f.event).toHaveBeenLastCalledWith({
        ...params,
        requestId: f.request.requestId,
        event: { type: "turn", threadId, turnId: "turn", modelDisplay: { model: "fixture-model" } },
      }),
    );
    expect(f.store.projectThreads(f.project).activeThreadId).toBe(threadId);
    expect(wire.configurationRequests).toEqual([{ cwd: f.project, includeLayers: false }]);
    expect(wire.requests.map(({ method, params }) => [method, params]).slice(2)).toEqual([
      [
        "thread/start",
        expect.objectContaining({
          cwd: f.project,
          experimentalRawEvents: true,
          sandbox: "read-only",
          approvalPolicy: "never",
          approvalsReviewer: "user",
          runtimeWorkspaceRoots: [f.project],
        }),
      ],
      [
        "turn/start",
        {
          threadId,
          model: "fixture-model",
          additionalContext: clarifyContext,
          input: [{ type: "text", text: f.request.text, text_elements: [] }],
        },
      ],
    ]);
    wire.send({
      method: "item/fileChange/patchUpdated",
      params: {
        ...turn,
        changes: [{ path: "actual.txt", kind: { type: "add" }, diff: "content\n" }],
      },
    });
    for (const [method, response] of routes) {
      wire.send({
        method,
        id: response.id,
        params: { ...turn, permissions: { network: { enabled: true } } },
      });
    }
    const requestFile = (id: string, extra?: object) =>
      wire.send({
        method: "item/fileChange/requestApproval",
        id,
        params: { ...turn, ...extra },
      });
    requestFile("broadened", { grantRoot: f.project });
    requestFile("wrong-thread", { threadId: "foreign-thread" });
    requestFile("wrong-turn", { turnId: "prior-turn" });
    requestFile("missing-snapshot", { itemId: "different-item" });
    expect(wire.replies).toEqual([
      ...routes.map(([, response]) => response),
      ...["broadened", "wrong-thread", "wrong-turn", "missing-snapshot"].map((id) =>
        decision(id, "decline"),
      ),
    ]);
    expect(f.event.mock.calls.map(([notice]) => notice.event.type)).toEqual([
      "thread",
      "turn",
      "fileChange",
    ]);

    requestFile("one-shot");
    const notice = f.event.mock.lastCall?.[0];
    const offer = notice?.event;
    if (offer?.type !== "fileApprovalRequested")
      throw new Error("No 05b approval from the workspace");
    expect(notice).toMatchObject({ ...params, requestId: f.request.requestId, event: turn });
    const answer = {
      ...params,
      ...turn,
      requestId: f.request.requestId,
      approvalKey: offer.approvalKey,
      decision: "accept",
    } as const;
    for (const mismatch of [
      { workspacePath: f.other },
      { requestId: "previous-request" },
      { threadId: "foreign-thread" },
      { turnId: "prior-turn" },
      { itemId: "another-item" },
      { approvalKey: "forged" },
    ])
      expect(() => f.workspace.decideFileApproval({ ...answer, ...mismatch })).toThrow();
    expect(wire.replies).not.toContainEqual({ id: "one-shot", result: expect.anything() });
    expect(f.workspace.decideFileApproval(answer)).toEqual({ answered: true });
    expect(() => f.workspace.decideFileApproval(answer)).toThrow();
    expect(wire.replies.filter((reply) => (reply as { id: string }).id === "one-shot")).toEqual([
      { id: "one-shot", result: { decision: "accept" } },
    ]);
    expect(f.event.mock.lastCall?.[0].event.type).toBe("fileApprovalClosed");
    wire.send({
      method: "item/fileChange/patchUpdated",
      params: {
        ...turn,
        changes: [{ path: "actual.txt", kind: { type: "add" }, diff: "revised content\n" }],
      },
    });
    requestFile("same-operation-new-request");
    expect(wire.replies).toContainEqual(decision("same-operation-new-request", "decline"));
    expect(
      f.event.mock.calls.filter(([notice]) => notice.event.type === "fileApprovalRequested"),
    ).toHaveLength(1);
    expect(wire.requests.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "thread/start",
      "turn/start",
    ]);
    await expect(
      f.workspace.interruptTurn({ ...params, ...turn, requestId: "another turn" }),
    ).rejects.toThrow();
    await expect(
      f.workspace.interruptTurn({
        ...params,
        ...turn,
        requestId: f.request.requestId,
        threadId: "foreign-thread",
      }),
    ).rejects.toThrow();
    expect(wire.requests.some(({ method }) => method === "turn/interrupt")).toBe(false);
    await expect(
      f.workspace.interruptTurn({ ...params, ...turn, requestId: f.request.requestId }),
    ).resolves.toEqual({ requested: true });
    expect(wire.requests.at(-1)).toMatchObject({
      method: "turn/interrupt",
      params: { threadId, turnId: turn.turnId },
    });
    wire.send({
      method: "turn/completed",
      params: { threadId, turn: { id: turn.turnId, status: "interrupted" } },
    });
    await vi.waitFor(() => expect(f.event.mock.calls.at(-1)?.[0].event.type).toBe("interrupted"));
    requestFile("after-turn");
    expect(wire.replies.at(-1)).toEqual(decision("after-turn", "decline"));
  } finally {
    await f.close();
  }
  expect(() => f.workspace.getMainChatPermissionModes(params)).toThrow();
});

test.each([
  "no receipt",
  "missing proof",
  "wrong cwd",
  "extra root",
  "network enabled",
  "approval enabled",
  "different reviewer",
  "named profile",
])("main chat does not bind or submit after thread/start returns %s", async (variant) => {
  const f = setup();
  const good = readOnlyReceipt("unbound", f.project);
  const wire = fakeEngine(() => {
    if (variant === "no receipt") return undefined;
    if (variant === "missing proof") return { thread: good.thread };
    if (variant === "wrong cwd") return { ...good, thread: { ...good.thread, cwd: f.other } };
    if (variant === "extra root") return { ...good, runtimeWorkspaceRoots: [f.project, f.other] };
    if (variant === "network enabled")
      return { ...good, sandbox: { type: "readOnly", networkAccess: true } };
    if (variant === "approval enabled") return { ...good, approvalPolicy: "on-request" };
    if (variant === "different reviewer") return { ...good, approvalsReviewer: "auto_review" };
    return { ...good, activePermissionProfile: { id: "custom-profile" } };
  });
  try {
    await f.workspace.selectWorkspace();
    await f.workspace.getConversationHistory({ workspacePath: f.project });
    f.workspace.submitMessage({ ...f.request, expectedThreadId: null });
    await vi.waitFor(() =>
      expect(f.event.mock.calls.map(([notice]) => notice.event.type)).toEqual(["error"]),
    );
    expect(wire.requests.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "thread/start",
    ]);
    expect(f.store.projectThreads(f.project)).toEqual({ activeThreadId: null, threads: [] });
  } finally {
    await f.close();
  }
});

test("a restored main chat cannot acquire unverified write access or mute its next read-only send", async () => {
  const f = setup();
  const savedId = "owned-saved-thread";
  const wire = fakeEngine(() => {
    const receipt = readOnlyReceipt(savedId, f.project);
    return { ...receipt, thread: { ...receipt.thread, turns: [] } };
  });
  const mismatch = fakeEngine(() => readOnlyReceipt(savedId, f.project));
  const next = fakeEngine(() => {
    const receipt = readOnlyReceipt(savedId, f.project);
    return { ...receipt, thread: { ...receipt.thread, turns: [] } };
  });
  const params = { workspacePath: f.project };
  try {
    await f.workspace.selectWorkspace();
    f.store.bind(f.project, savedId);
    await expect(f.workspace.getConversationHistory(params)).resolves.toEqual([]);
    expect(f.workspace.getMainChatPermissionModes(params)).toEqual([
      "read-only",
      "request-approval",
      "auto-review",
      "full-access",
    ]);
    f.workspace.submitMessage({
      ...f.request,
      expectedThreadId: savedId,
      permissionMode: "auto-review",
    });
    await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe("error"));
    await mismatch.closed;
    expect(mismatch.requests.some(({ method }) => method === "turn/start")).toBe(false);
    expect(wire.requests.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "thread/resume",
    ]);
    expect(wire.requests.at(-1)?.params).toMatchObject({
      threadId: savedId,
      sandbox: "read-only",
      approvalPolicy: "never",
    });
    expect(f.store.projectThreads(f.project).activeThreadId).toBe(savedId);

    const readOnlyRequest = {
      ...f.request,
      requestId: "read-only-retry",
      expectedThreadId: savedId,
    };
    expect(f.workspace.submitMessage(readOnlyRequest)).toEqual({
      requestId: readOnlyRequest.requestId,
    });
    await vi.waitFor(() =>
      expect(f.event).toHaveBeenLastCalledWith({
        ...params,
        requestId: readOnlyRequest.requestId,
        event: { type: "turn", threadId: savedId, turnId: "turn" },
      }),
    );
    expect(next.requests.slice(3)).toEqual([
      expect.objectContaining({
        method: "turn/start",
        params: {
          threadId: savedId,
          additionalContext: {
            "codexbun-clarify": {
              kind: "application",
              value: expect.stringContaining("Clarification does not grant approvals."),
            },
          },
          input: [{ type: "text", text: readOnlyRequest.text, text_elements: [] }],
        },
      }),
    ]);
    next.send({
      method: "turn/completed",
      params: { threadId: savedId, turn: { id: "turn", status: "completed" } },
    });
  } finally {
    await f.close();
  }
});

test("opening a saved thread is display-only; the first send resumes with verified policy", async () => {
  const f = setup();
  const id = "0198eb48-8953-7f24-9acc-000000000001";
  const thread = {
    id,
    cwd: f.project,
    ephemeral: false,
    archived: false,
    turns: [historyTurn("saved", "completed")],
  };
  const read = fakeEngine(() => ({ thread }));
  const run = fakeEngine(() => ({ ...readOnlyReceipt(id, f.project), thread }));
  try {
    await f.workspace.selectWorkspace();
    f.store.bind(f.project, id);
    await expect(
      f.workspace.getConversationHistory({ workspacePath: f.project }),
    ).resolves.toMatchObject([{ threadId: id, turnId: "saved", status: "completed" }]);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(read.requests.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "thread/read",
    ]);
    expect(f.event).not.toHaveBeenCalled();
    f.workspace.submitMessage({ ...f.request, expectedThreadId: id });
    await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe("turn"));
    expect(run.requests[2]).toMatchObject({
      method: "thread/resume",
      params: { threadId: id, sandbox: "read-only" },
    });
    expect(run.requests[3]).toMatchObject({ method: "turn/start", params: { threadId: id } });
  } finally {
    await f.close();
  }
});

test.each(["ok", "stale", "image", "approval", "unknown-revert", "policy-after-revert"] as const)(
  "same-thread edit and resend (%s)",
  async (scenario) => {
    const f = setup();
    const id = "0198eb48-8953-7f24-9acc-000000000001";
    const timestamp = 1_770_000_000;
    const prefix = { ...historyTurn("kept", "completed"), itemsView: "full", startedAt: timestamp };
    const edited = {
      ...historyTurn("edited", "completed"),
      itemsView: "full",
      items: [
        {
          id: "user",
          type: "userMessage",
          content: [
            { type: "text", text: "prior prompt", text_elements: [] },
            ...(scenario === "image" ? [{ type: "image", url: "data:image/png;base64,AA==" }] : []),
          ],
        },
      ],
    };
    const tail = { ...historyTurn("tail", "completed"), itemsView: "full" };
    const thread = {
      id,
      cwd: f.project,
      ephemeral: false,
      archived: false,
      status: { type: scenario === "approval" ? "active" : "idle" },
      turns: [prefix, edited, tail],
    };
    let reverted = false;
    fakeEngine(() => ({ thread }));
    const wire = fakeEngine(
      (method, params) => {
        if (method === "thread/revert") {
          reverted = true;
          return scenario === "unknown-revert" ? {} : { thread: { ...thread, turns: [] } };
        }
        if (method === "thread/turns/list") {
          if (reverted) return { data: [prefix], nextCursor: null };
          return params.cursor
            ? { data: [tail], nextCursor: null }
            : { data: [prefix, edited], nextCursor: "next" };
        }
        const policy = readOnlyReceipt(id, f.project);
        return {
          ...policy,
          turnsBackwardsCursor: "paginated",
          approvalPolicy: scenario === "policy-after-revert" && reverted ? "on-request" : "never",
          thread,
        };
      },
      "replacement",
      timestamp + 1,
    );
    try {
      await f.workspace.selectWorkspace();
      f.store.bind(f.project, id);
      const history = await f.workspace.getConversationHistory({ workspacePath: f.project });
      expect(history[0]?.startedAtMs).toBe(timestamp * 1000);
      expect(history[1]).not.toHaveProperty("startedAtMs");
      const input: SubmitMessage = {
        ...f.request,
        expectedThreadId: id,
        editFrom: {
          turnId: "edited",
          expectedLastTurnId: scenario === "stale" ? "edited" : "tail",
          originalText: "prior prompt",
        },
      };
      f.workspace.submitMessage(input);
      if (scenario === "ok") {
        await vi.waitFor(() =>
          expect(f.event.mock.lastCall?.[0].event).toMatchObject({
            type: "turn",
            threadId: id,
            turnId: "replacement",
            startedAtMs: (timestamp + 1) * 1000,
          }),
        );
        expect(f.event.mock.calls.map(([notice]) => notice.event.type)).toEqual([
          "editRolledBack",
          "turn",
        ]);
        expect(wire.requests.find(({ method }) => method === "thread/revert")?.params).toEqual({
          threadId: id,
          beforeTurnId: "edited",
        });
        expect(wire.requests.map(({ method }) => method).slice(-4)).toEqual([
          "thread/revert",
          "thread/turns/list",
          "thread/resume",
          "turn/start",
        ]);
        expect(() => f.workspace.submitMessage(input)).toThrow();
        wire.send({
          method: "turn/completed",
          params: { threadId: id, turn: { id: "replacement", status: "completed" } },
        });
      } else {
        await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe("error"));
        expect(wire.requests.some(({ method }) => method === "turn/start")).toBe(false);
        expect(reverted).toBe(scenario === "unknown-revert" || scenario === "policy-after-revert");
        expect(f.event.mock.calls.some(([notice]) => notice.event.type === "editRolledBack")).toBe(
          scenario === "policy-after-revert",
        );
        if (reverted)
          expect(f.event.mock.lastCall?.[0].event).toMatchObject({
            message: expect.stringContaining("替换消息未发送"),
          });
      }
      expect(f.store.projectThreads(f.project).activeThreadId).toBe(id);
    } finally {
      await f.close();
    }
  },
);

test.each(["wrong-id", "wrong-workspace", "archived"] as const)(
  "a read-only receipt with %s cannot expose history or enable a send",
  async (fault) => {
    const f = setup();
    const id = "0198eb48-8953-7f24-9acc-000000000001";
    const read = fakeEngine(() => ({
      thread: {
        id: fault === "wrong-id" ? "other-thread" : id,
        cwd: fault === "wrong-workspace" ? f.other : f.project,
        archived: fault === "archived",
        ephemeral: false,
        turns: [historyTurn("private", "completed")],
      },
    }));
    try {
      await f.workspace.selectWorkspace();
      f.store.bind(f.project, id);
      await expect(
        f.workspace.getConversationHistory({ workspacePath: f.project }),
      ).rejects.toThrow("Invalid saved thread history");
      expect(() => f.workspace.submitMessage({ ...f.request, expectedThreadId: id })).toThrow(
        /history/i,
      );
      expect(read.requests.map(({ method }) => method)).toEqual([
        "initialize",
        "initialized",
        "thread/read",
      ]);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(f.event).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  },
);

test("a saved thread with a mismatched resume receipt cannot be rerouted or replayed as a fresh turn", async () => {
  const f = setup();
  const wire = fakeEngine(() => {
    const receipt = readOnlyReceipt("wrong-thread", f.project);
    return { ...receipt, thread: { ...receipt.thread, turns: [] } };
  });
  try {
    await f.workspace.selectWorkspace();
    f.store.bind(f.project, "owned-saved-thread");
    await expect(f.workspace.getConversationHistory({ workspacePath: f.project })).rejects.toThrow(
      /mismatched/i,
    );
    expect(() =>
      f.workspace.submitMessage({ ...f.request, expectedThreadId: "owned-saved-thread" }),
    ).toThrow(/history/i);
    expect(wire.requests.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "thread/resume",
    ]);
    expect(wire.requests.at(-1)).toMatchObject({
      params: { threadId: "owned-saved-thread", sandbox: "read-only" },
    });
    expect(f.store.projectThreads(f.project).activeThreadId).toBe("owned-saved-thread");
    expect(f.event).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test.each([
  [false, "full-access", "user"],
  [true, "full-access", "user"],
  [false, "request-approval", "user"],
  [true, "request-approval", "user"],
  [false, "auto-review", "auto_review"],
  [true, "auto-review", "auto_review"],
] as const)(
  "dedicated checked connection and read-only afterward (saved=%s, mode=%s)",
  async (saved, permissionMode, approvalsReviewer) => {
    const workspaceWrite = permissionMode !== "full-access";
    const f = setup();
    const id = "owned";
    const receipt = {
      ...readOnlyReceipt(id, f.project),
      thread: { id, cwd: f.project, turns: [] },
    };
    const original = saved ? fakeEngine(() => receipt) : undefined;
    const full = fakeEngine(() => ({
      ...receipt,
      approvalsReviewer,
      approvalPolicy: workspaceWrite ? "on-request" : "never",
      sandbox: workspaceWrite
        ? {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          }
        : { type: "dangerFullAccess" },
    }));
    const next = fakeEngine(() => receipt);
    try {
      await f.workspace.selectWorkspace();
      if (saved) f.store.bind(f.project, id);
      await f.workspace.getConversationHistory({ workspacePath: f.project });
      const chosen = { ...f.request, permissionMode };
      expect(() => f.workspace.submitMessage(chosen)).toThrow();
      expect(() => f.workspace.submitMessage({ ...chosen, expectedThreadId: "foreign" })).toThrow();
      f.workspace.submitMessage({ ...chosen, expectedThreadId: saved ? id : null });
      await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe("turn"));
      expect(original?.requests.some(({ method }) => method === "turn/start") ?? false).toBe(false);
      expect(full.requests[2]).toMatchObject({
        method: saved ? "thread/resume" : "thread/start",
        params: {
          sandbox: workspaceWrite ? "workspace-write" : "danger-full-access",
          approvalPolicy: workspaceWrite ? "on-request" : "never",
          approvalsReviewer,
          runtimeWorkspaceRoots: [f.project],
        },
      });
      expect(full.requests[2]?.params).not.toHaveProperty("experimentalRawEvents");
      const finish = {
        method: "turn/completed",
        params: { threadId: id, turn: { id: "turn", status: "completed" } },
      };
      full.send(finish);
      await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe("completed"));
      await full.closed;
      f.workspace.submitMessage({ ...f.request, requestId: "next", expectedThreadId: id });
      await vi.waitFor(() => expect(next.requests.at(-1)?.method).toBe("turn/start"));
      expect(next.requests[2]).toMatchObject({
        method: "thread/resume",
        params: { threadId: id, sandbox: "read-only" },
      });
      expect(next.requests[2]?.params).not.toHaveProperty("experimentalRawEvents");
      expect(full.requests.filter(({ method }) => method === "turn/start")).toHaveLength(1);
      next.send(finish);
    } finally {
      await f.close();
    }
  },
);

test.each(["wrong sandbox", "contradictory sandbox", "foreign workspace", "profile", "reviewer"])(
  "full access rejects %s with no turn, bind, or read-only fallback",
  async (variant) => {
    const f = setup();
    const good = {
      ...readOnlyReceipt("unbound", f.project),
      sandbox: { type: "dangerFullAccess" },
    };
    const overrides: Record<string, object> = {
      "wrong sandbox": { sandbox: { type: "readOnly", networkAccess: false } },
      "contradictory sandbox": { sandbox: { ...good.sandbox, networkAccess: false } },
      "foreign workspace": { cwd: f.other },
      profile: { activePermissionProfile: { id: "named" } },
      reviewer: { approvalsReviewer: "auto_review" },
    };
    const wire = fakeEngine(() => ({ ...good, ...overrides[variant] }));
    try {
      await f.workspace.selectWorkspace();
      await f.workspace.getConversationHistory({ workspacePath: f.project });
      f.workspace.submitMessage({
        ...f.request,
        expectedThreadId: null,
        permissionMode: "full-access",
      });
      await vi.waitFor(() =>
        expect(f.event.mock.calls.map(([n]) => n.event.type)).toEqual(["error"]),
      );
      expect(wire.requests.map(({ method }) => method)).toEqual([
        "initialize",
        "initialized",
        "thread/start",
      ]);
      expect(f.store.projectThreads(f.project).activeThreadId).toBeNull();
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      await f.close();
    }
  },
);

test.each([true, false])(
  "explicitly read-only projectless turn requires a persistent isolated engine receipt (%s)",
  async (ephemeral) => {
    const f = setup();
    try {
      const before = f.workspace.listSavedProjects();
      await expect(f.workspace.startLocalChat({ path: f.project } as never)).rejects.toThrow();
      const local = await f.workspace.startLocalChat();
      const cwd = join(f.scratchBase, readdirSync(f.scratchBase)[0]!);
      expect(local).toEqual({
        kind: "projectless",
        name: "不在项目中工作",
        path: expect.stringMatching(/^local-chat:/),
      });
      expect(local.path).not.toBe(cwd);
      expect(readdirSync(cwd)).toEqual([]);
      expect(f.workspace.listSavedProjects()).toEqual(before);
      expect(f.store.lastWorkspace()).toBe(f.other);
      const scope = { workspacePath: local.path };
      expect(await f.workspace.listWorkspaceThreads(scope)).toEqual({
        activeThreadId: null,
        threads: [],
      });
      await expect(f.workspace.getConversationHistory(scope)).resolves.toEqual([]);
      expect(f.workspace.getMainChatPermissionModes(scope)).toEqual([
        "request-approval",
        "read-only",
      ]);
      const message = {
        ...f.request,
        ...scope,
        expectedThreadId: null,
        permissionMode: "read-only" as const,
      };
      expect(() =>
        f.workspace.submitMessage({ ...message, permissionMode: "full-access" }),
      ).toThrow();
      expect(() => f.workspace.submitMessage({ ...message, workspacePath: cwd })).toThrow();
      await expect(
        f.workspace.getProjectFile({ ...scope, relativePath: "test" }),
      ).rejects.toThrow();
      await expect(
        f.workspace.getProjectDirectory({ ...scope, relativePath: "" }),
      ).rejects.toThrow();
      await expect(f.workspace.openProjectTerminal(scope)).rejects.toThrow();
      await expect(f.workspace.getGitWorktreeStatus(scope)).rejects.toThrow();
      await expect(f.workspace.sendSideChat({ ...scope, text: "test" })).rejects.toThrow();
      expect(spawn).not.toHaveBeenCalled();
      const wire = fakeEngine(() => ({
        ...readOnlyReceipt("a1000000-0000-4000-8000-000000000000", cwd),
        thread: { id: "a1000000-0000-4000-8000-000000000000", cwd, ephemeral },
      }));
      f.workspace.submitMessage(message);
      await vi.waitFor(() =>
        expect(f.event.mock.lastCall?.[0].event.type).toBe(ephemeral ? "error" : "turn"),
      );
      expect(wire.requests[2]).toMatchObject({
        method: "thread/start",
        params: {
          cwd,
          sandbox: "read-only",
          ephemeral: false,
          experimentalRawEvents: true,
          approvalPolicy: "never",
          runtimeWorkspaceRoots: [cwd],
        },
      });
      if (!ephemeral) {
        expect(f.event.mock.lastCall?.[0].workspacePath).toBe(local.path);
        expect((await f.workspace.listWorkspaceThreads(scope)).activeThreadId).toBe(
          "a1000000-0000-4000-8000-000000000000",
        );
        await expect(f.workspace.startLocalChat()).rejects.toThrow();
        wire.send({
          method: "turn/completed",
          params: {
            threadId: "a1000000-0000-4000-8000-000000000000",
            turn: { id: "turn", status: "completed" },
          },
        });
        await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe("completed"));
        await new Promise<void>((r) => setImmediate(r));
        f.workspace.submitMessage({
          ...message,
          requestId: "follow-up",
          expectedThreadId: "a1000000-0000-4000-8000-000000000000",
        });
        await vi.waitFor(() =>
          expect(wire.requests.filter(({ method }) => method === "turn/start")).toHaveLength(2),
        );
        expect(spawn).toHaveBeenCalledTimes(1);
        wire.send({
          method: "turn/completed",
          params: {
            threadId: "a1000000-0000-4000-8000-000000000000",
            turn: { id: "turn", status: "completed" },
          },
        });
        await new Promise<void>((r) => setImmediate(r));
      } else {
        expect(wire.requests.map(({ method }) => method)).not.toContain("turn/start");
      }
      expect(f.store.projectThreads(f.other).activeThreadId).toBe("foreign-thread");
      const next = await f.workspace.startLocalChat();
      expect(next.path).not.toBe(local.path);
      expect(existsSync(cwd)).toBe(!ephemeral);
      expect(() => f.workspace.submitMessage(message)).toThrow();
      expect(f.workspace.listSavedProjects()).toEqual(before);
      await f.workspace.close();
      const threadId = "a1000000-0000-4000-8000-000000000000";
      expect(readdirSync(f.scratchBase).sort()).toEqual(
        ephemeral ? [] : [basename(cwd), threadId + ".json", threadId + ".activity.sqlite"].sort(),
      );
      if (!ephemeral) {
        const reopened = createWindowWorkspace(
          async () => [],
          { binary: resolve("fixture-codex.exe"), onEvent: vi.fn() },
          f.event,
          f.store,
          f.scratchBase,
        );
        try {
          const blank = await reopened.startLocalChat();
          const catalog = await reopened.listWorkspaceThreads({ workspacePath: blank.path });
          expect(catalog.threads).toHaveLength(1);
          const id = catalog.threads[0]!.id;
          const previous = await reopened.startLocalChat({ threadId: id });
          const engine = fakeEngine(() => ({
            ...readOnlyReceipt(id, cwd),
            thread: {
              id,
              cwd,
              ephemeral: false,
              archived: false,
              turns: [
                {
                  id: "saved-turn",
                  status: "completed",
                  items: [
                    {
                      id: "u",
                      type: "userMessage",
                      content: [{ type: "text", text: "saved prompt" }],
                    },
                  ],
                },
              ],
            },
          }));
          const history = await reopened.getConversationHistory({ workspacePath: previous.path });
          expect(history).toMatchObject([{ turnId: "saved-turn", prompt: "saved prompt" }]);
          expect(engine.requests.some((request) => request.method === "thread/read")).toBe(true);
          expect(engine.requests.some((request) => request.method === "thread/resume")).toBe(false);
          expect(engine.requests.some((request) => request.method === "thread/start")).toBe(false);
        } finally {
          await reopened.close();
        }
      }
    } finally {
      await f.close();
    }
  },
);

test("projectless approval starts by default and revalidates the saved thread on subsequent sends", async () => {
  const f = setup();
  try {
    const local = await f.workspace.startLocalChat();
    const scope = { workspacePath: local.path };
    await f.workspace.getConversationHistory(scope);
    const cwd = join(f.scratchBase, readdirSync(f.scratchBase)[0]!);
    const id = "a1000000-0000-4000-8000-000000000003";
    const receipt = {
      ...readOnlyReceipt(id, cwd),
      thread: { id, cwd, ephemeral: false, turns: [] },
    };
    for (const [index, mode] of (
      ["request-approval", "request-approval", "read-only", "request-approval"] as const
    ).entries()) {
      const readOnly = mode === "read-only";
      const wire = fakeEngine(() => ({
        ...receipt,
        approvalPolicy: readOnly ? "never" : "on-request",
      }));
      f.workspace.submitMessage({
        ...f.request,
        ...scope,
        requestId: String(index),
        expectedThreadId: index === 0 ? null : id,
        ...(readOnly ? { permissionMode: mode } : {}),
      });
      await waitForNotice(f, "turn");
      expect(wire.requests).toContainEqual(
        expect.objectContaining({
          method: index === 0 ? "thread/start" : "thread/resume",
          params: expect.objectContaining({
            ...(index === 0 ? { ephemeral: false } : { threadId: id }),
            sandbox: readOnly ? "read-only" : "workspace-write",
            approvalPolicy: readOnly ? "never" : "on-request",
            approvalsReviewer: "user",
            runtimeWorkspaceRoots: [cwd],
          }),
        }),
      );
      wire.send({
        method: "turn/completed",
        params: { threadId: id, turn: { id: "turn", status: "completed" } },
      });
      await waitForNotice(f, "completed");
    }
  } finally {
    await f.close();
  }
});

function historyTurn(id: string, status: "interrupted" | "completed") {
  return {
    durationMs: 1500,
    id,
    status,
    error: null,
    items: [
      {
        id: `${id}-prompt`,
        type: "userMessage",
        content: [{ type: "text", text: "original prompt", text_elements: [] }],
      },
    ],
  };
}

type PermissionFixture = ReturnType<typeof setup>;

function recoveryFixture(f: PermissionFixture, threadId: string, turnId = "turn") {
  const scope = { workspacePath: f.project };
  const receipt = readOnlyReceipt(threadId, f.project);
  const tail = historyTurn(turnId, "interrupted");
  const restored = (items: unknown[] = tail.items) => ({
    ...receipt,
    thread: {
      ...receipt.thread,
      ephemeral: false,
      archived: false,
      status: { type: "notLoaded" },
      turns: [{ ...tail, itemsView: "full", items }],
    },
  });
  const followUp = {
    ...scope,
    requestId: "continue-attempt",
    text: CONTINUE_PROMPT,
    expectedThreadId: threadId,
    continueFromTurnId: turnId,
  };
  return { scope, receipt, tail, restored, followUp };
}

function rawLiveTurn(
  wire: ReturnType<typeof fakeEngine>,
  threadId: string,
  turnId = "turn",
  rawStream = true,
) {
  wire.send({
    method: "turn/started",
    params: {
      threadId,
      turn: { id: turnId, status: "inProgress", items: [], itemsView: "notLoaded" },
    },
  });
  if (rawStream) {
    wire.sendRaw({
      method: "rawResponseItem/completed",
      params: {
        threadId,
        turnId,
        item: {
          type: "additional_tools",
          role: "developer",
          tools: [{ type: "function", name: "declared_only" }],
        },
      },
    });
    wire.sendRaw({
      method: "rawResponseItem/completed",
      params: {
        threadId,
        turnId,
        item: { type: "message", role: "user", content: [{ type: "input_text", text: "fixture" }] },
      },
    });
  }
}

function rawInterrupted(wire: ReturnType<typeof fakeEngine>, threadId: string, turnId = "turn") {
  wire.send({
    method: "turn/completed",
    params: {
      threadId,
      turn: { id: turnId, status: "interrupted", items: [], itemsView: "notLoaded" },
    },
  });
}

async function waitForNotice(f: PermissionFixture, type: string) {
  await vi.waitFor(() => expect(f.event.mock.lastCall?.[0].event.type).toBe(type));
}

const turnStarts = (wire: ReturnType<typeof fakeEngine>) =>
  wire.requests.filter(({ method }) => method === "turn/start");

test("refresh cannot restore continuation after an interrupted receipt contradicts completion", async () => {
  const f = setup();
  const threadId = "018fc16b-1c00-7000-8000-000000000902";
  const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
  const wire = fakeEngine(() => receipt);
  try {
    await f.workspace.selectWorkspace();
    await f.workspace.getConversationHistory(scope);
    wire.beforeTurnReceipt(() => rawLiveTurn(wire, threadId));
    f.workspace.submitMessage(f.request);
    await waitForNotice(f, "turn");
    rawInterrupted(wire, threadId);
    wire.send({
      method: "turn/completed",
      params: { threadId, turn: { id: "turn", status: "completed", items: [] } },
    });
    await waitForNotice(f, "error");
    expect(f.event.mock.lastCall?.[0].event).toMatchObject({ recoveryStatus: "unknown" });
    const refresh = fakeEngine(() => restored());
    const displayed = (await f.workspace.getConversationHistory(scope)).at(-1);
    expect(refresh.requests.at(-1)).toMatchObject({
      method: "thread/read",
      params: { threadId, includeTurns: true },
    });
    expect(displayed).toMatchObject({ threadId, turnId: "turn", status: "unknown" });
    expect(displayed).not.toHaveProperty("durationMs");
    expect(() => f.workspace.submitMessage(followUp)).toThrow(/最近一次中断/);
    expect(turnStarts(wire)).toHaveLength(1);
    expect(turnStarts(refresh)).toHaveLength(0);
    expect(spawn).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
  }
});

test("continuation reserves synchronously, rejects elevated permission, and can retry an unconsumed policy failure", async () => {
  const f = setup();
  const threadId = "018fc16b-1c00-7000-8000-000000000901";
  const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
  const wire = fakeEngine(() => receipt);
  try {
    await f.workspace.selectWorkspace();
    await f.workspace.getConversationHistory(scope);
    wire.beforeTurnReceipt(() => {
      rawLiveTurn(wire, threadId);
      wire.send({
        method: "error",
        params: {
          threadId,
          turnId: "turn",
          willRetry: true,
          error: { message: "Reconnecting... 1/5" },
        },
      });
    });
    f.workspace.submitMessage(f.request);
    await waitForNotice(f, "connection");
    rawInterrupted(wire, threadId);
    await waitForNotice(f, "interrupted");
    for (const invalid of [
      { workspacePath: f.other },
      { continueFromTurnId: "older" },
      { expectedThreadId: undefined },
      { requestId: f.request.requestId },
      { text: `${CONTINUE_PROMPT} ` },
      {
        images: [
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT+0AAAAASUVORK5CYII=",
        ],
      },
      { permissionMode: "full-access" } as const,
    ])
      expect(() => f.workspace.submitMessage({ ...followUp, ...invalid })).toThrow();
    expect(turnStarts(wire)).toHaveLength(1);
    expect(spawn).toHaveBeenCalledTimes(1);

    const displayRefresh = fakeEngine(() => restored());
    await f.workspace.getConversationHistory(scope);
    expect(displayRefresh.requests.at(-1)?.method).toBe("thread/read");
    const probe = fakeEngine(() => restored());
    const wrongPolicy = fakeEngine(() => ({
      ...restored(),
      sandbox: { type: "dangerFullAccess" },
    }));
    expect(f.workspace.submitMessage(followUp)).toEqual({ requestId: followUp.requestId });
    const manualRetry = { ...followUp, requestId: "continue-retry" };
    expect(() => f.workspace.submitMessage(manualRetry)).toThrow(/in progress/);
    await waitForNotice(f, "error");
    expect(f.event.mock.lastCall?.[0]).toMatchObject({
      requestId: followUp.requestId,
      event: { type: "error", message: expect.stringMatching(/无法确认只读/) },
    });
    expect(probe.requests.slice(2)).toEqual([
      expect.objectContaining({ method: "thread/read", params: { threadId, includeTurns: true } }),
    ]);
    expect(turnStarts(wrongPolicy)).toHaveLength(0);
    expect(() => f.workspace.submitMessage(followUp)).toThrow(/新的请求标识/);

    const probeOnRetry = fakeEngine(() => restored());
    const next = fakeEngine(() => restored(), "continued-turn");
    expect(f.workspace.submitMessage(manualRetry)).toEqual({ requestId: manualRetry.requestId });
    await waitForNotice(f, "turn");
    expect(f.event.mock.lastCall?.[0]).toMatchObject({
      requestId: manualRetry.requestId,
      event: { type: "turn", threadId, turnId: "continued-turn" },
    });
    expect(turnStarts(probeOnRetry)).toHaveLength(0);
    expect(next.requests.at(-1)).toMatchObject({
      method: "turn/start",
      params: { threadId, input: [{ type: "text", text: CONTINUE_PROMPT, text_elements: [] }] },
    });
    next.send({
      id: "recovery-patch",
      method: "item/fileChange/requestApproval",
      params: { threadId, turnId: "continued-turn", itemId: "patch" },
    });
    await vi.waitFor(() =>
      expect(next.replies).toContainEqual(decision("recovery-patch", "decline")),
    );
    expect(f.event.mock.lastCall?.[0].event.type).toBe("turn");
    rawLiveTurn(next, threadId, "continued-turn");
    rawInterrupted(next, threadId, "continued-turn");
    await waitForNotice(f, "interrupted");
    expect(() => f.workspace.submitMessage({ ...followUp, requestId: "stale" })).toThrow(
      /最近一次中断/,
    );
    const cleanButChained = fakeEngine(() =>
      recoveryFixture(f, threadId, "continued-turn").restored(),
    );
    f.workspace.submitMessage({
      ...followUp,
      requestId: "next-link",
      continueFromTurnId: "continued-turn",
    });
    await waitForNotice(f, "error");
    expect(turnStarts(cleanButChained)).toHaveLength(0);
    expect(turnStarts(next)).toHaveLength(1);
  } finally {
    await f.close();
  }
});

test.each(["completed", "interrupted"] as const)(
  "restored history checks the latest turn but cannot prove no transient tool starts (%s)",
  async (status) => {
    const f = setup();
    const threadId = "owned-saved-thread";
    const { scope, followUp, restored } = recoveryFixture(f, threadId, "latest");
    const history = () => {
      const result = restored();
      return {
        ...result,
        thread: {
          ...result.thread,
          turns: [
            historyTurn("older", "interrupted"),
            { ...historyTurn("latest", status), itemsView: "full" },
          ],
        },
      };
    };
    const wire = fakeEngine(history);
    try {
      await f.workspace.selectWorkspace();
      f.store.bind(f.project, threadId);
      expect(() => f.workspace.submitMessage(followUp)).toThrow(/history/i);
      expect((await f.workspace.getConversationHistory(scope)).at(-1)).toMatchObject({
        threadId,
        turnId: "latest",
        status,
      });
      expect(() => f.workspace.submitMessage({ ...followUp, continueFromTurnId: "older" })).toThrow(
        /最近一次中断/,
      );
      if (status === "completed") {
        expect(() => f.workspace.submitMessage(followUp)).toThrow(/最近一次中断/);
      } else {
        const probe = fakeEngine(history);
        f.workspace.submitMessage(followUp);
        await waitForNotice(f, "error");
        expect(probe.requests.at(-1)?.method).toBe("thread/read");
        expect(turnStarts(probe)).toHaveLength(0);
      }
      expect(turnStarts(wire)).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
);

test.each(["live", "raw-response", "persisted"] as const)(
  "a raw tool excluded from display blocks Continue even when the other view looks clean (%s)",
  async (view) => {
    const f = setup();
    const threadId = "owned-thread";
    const { scope, receipt, tail, restored, followUp } = recoveryFixture(f, threadId);
    const wire = fakeEngine(() => receipt);
    const rawTool = { id: "write-before-abort", type: "dynamicToolCall", status: "failed" };
    try {
      await f.workspace.selectWorkspace();
      await f.workspace.getConversationHistory(scope);
      f.workspace.submitMessage(f.request);
      await waitForNotice(f, "turn");
      rawLiveTurn(wire, threadId);
      if (view === "live")
        wire.send({ method: "item/started", params: { threadId, turnId: "turn", item: rawTool } });
      if (view === "raw-response")
        wire.send({
          method: "rawResponseItem/completed",
          params: { threadId, turnId: "turn", item: { type: "function_call" } },
        });
      rawInterrupted(wire, threadId);
      await waitForNotice(f, "interrupted");
      const probe = fakeEngine(() =>
        restored(view === "persisted" ? [...tail.items, rawTool] : tail.items),
      );
      f.workspace.submitMessage(followUp);
      await waitForNotice(f, "error");
      expect(f.event.mock.lastCall?.[0].event).toMatchObject({
        message: expect.stringMatching(/无法确认上一回合/),
      });
      expect(turnStarts(wire)).toHaveLength(1);
      expect(probe.requests.at(-1)?.method).toBe("thread/read");
      f.workspace.submitMessage({
        ...scope,
        requestId: "intentional-new-message",
        text: "Inspect the existing result without repeating the previous operation",
        expectedThreadId: threadId,
      });
      await waitForNotice(f, "turn");
      expect(turnStarts(wire)).toHaveLength(2);
      wire.send({
        method: "turn/completed",
        params: { threadId, turn: { id: "turn", status: "completed" } },
      });
      await waitForNotice(f, "completed");
    } finally {
      await f.close();
    }
  },
);

test.each(["stale target", "partial history", "no raw stream", "reserved prompt"] as const)(
  "Continue fails closed after checking the live/persisted route: %s",
  async (scenario) => {
    const f = setup();
    const threadId = "owned-thread";
    const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
    const wire = fakeEngine(() => receipt);
    try {
      await f.workspace.selectWorkspace();
      await f.workspace.getConversationHistory(scope);
      f.workspace.submitMessage(f.request);
      await waitForNotice(f, "turn");
      rawLiveTurn(wire, threadId, "turn", scenario !== "no raw stream");
      rawInterrupted(wire, threadId);
      await waitForNotice(f, "interrupted");
      const probe = fakeEngine(() => {
        const result = restored();
        if (scenario === "stale target") f.store.bind(f.project, "another-owner");
        if (scenario === "reserved prompt")
          return restored([
            {
              id: "reserved-history-input",
              type: "userMessage",
              content: [{ type: "text", text: CONTINUE_PROMPT, text_elements: [] }],
            },
          ]);
        if (scenario === "partial history")
          return {
            ...result,
            thread: {
              ...result.thread,
              turns: [{ ...result.thread.turns[0], itemsView: "summary" }],
            },
          };
        return result;
      });
      f.workspace.submitMessage(followUp);
      await waitForNotice(f, "error");
      expect(turnStarts(wire)).toHaveLength(1);
      expect(probe.requests.at(-1)?.method).toBe("thread/read");
      // None of these denials consumed the source, even if the read had begun.
      expect(() => f.store.claimContinuation(threadId, "turn")).not.toThrow();
    } finally {
      await f.close();
    }
  },
);

test.each(["full-access", "image", "plan"] as const)(
  "an interrupted %s source cannot establish recovery evidence even if its history looks plain",
  async (kind) => {
    const f = setup();
    const threadId = "owned-ineligible-thread";
    const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
    const wire = fakeEngine(() => ({
      ...receipt,
      model: "fixture-model",
      ...(kind === "full-access" ? { sandbox: { type: "dangerFullAccess" } } : {}),
    }));
    try {
      await f.workspace.selectWorkspace();
      await f.workspace.getConversationHistory(scope);
      wire.beforeTurnReceipt(() => rawLiveTurn(wire, threadId));
      const options: Partial<SubmitMessage> =
        kind === "full-access"
          ? { permissionMode: "full-access", expectedThreadId: null }
          : kind === "plan"
            ? { options: { collaborationMode: "plan" } }
            : {
                images: [
                  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT+0AAAAASUVORK5CYII=",
                ],
              };
      f.workspace.submitMessage({ ...f.request, ...options });
      await waitForNotice(f, "turn");
      rawInterrupted(wire, threadId);
      await waitForNotice(f, "interrupted");
      const startParams = wire.requests.find(({ method }) => method === "thread/start")?.params;
      if (kind === "full-access") expect(startParams).not.toHaveProperty("experimentalRawEvents");
      else expect(startParams).toHaveProperty("experimentalRawEvents", true);
      const probe = fakeEngine(() => restored());
      f.workspace.submitMessage(followUp);
      await waitForNotice(f, "error");
      expect(probe.requests.at(-1)?.method).toBe("thread/read");
      expect(turnStarts(wire)).toHaveLength(1);
      expect(() => f.store.claimContinuation(threadId, "turn")).not.toThrow();
    } finally {
      await f.close();
    }
  },
);

test("a new interrupted turn on a resumed connection cannot use unsolicited raw packets for recovery", async () => {
  const f = setup();
  const threadId = "owned-resumed-thread";
  const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
  const history = () => ({ ...receipt, thread: { ...receipt.thread, turns: [] } });
  const wire = fakeEngine(history);
  try {
    await f.workspace.selectWorkspace();
    f.store.bind(f.project, threadId);
    await f.workspace.getConversationHistory(scope);
    f.workspace.submitMessage({ ...f.request, expectedThreadId: threadId });
    await waitForNotice(f, "turn");
    expect(
      wire.requests.find(({ method }) => method === "thread/resume")?.params,
    ).not.toHaveProperty("experimentalRawEvents");
    rawLiveTurn(wire, threadId);
    // Simulate a stray packet as well as the pinned server's normal suppression.
    wire.send({
      method: "rawResponseItem/completed",
      params: {
        threadId,
        turnId: "turn",
        item: { type: "message", role: "user", content: [{ type: "input_text", text: "fixture" }] },
      },
    });
    rawInterrupted(wire, threadId);
    await waitForNotice(f, "interrupted");
    const probe = fakeEngine(() => restored());
    f.workspace.submitMessage(followUp);
    await waitForNotice(f, "error");
    expect(turnStarts(wire)).toHaveLength(1);
    expect(probe.requests.at(-1)?.method).toBe("thread/read");
  } finally {
    await f.close();
  }
});

test("a lost turn/start receipt consumes Continue even though the old tail still looks interrupted", async () => {
  const f = setup();
  const threadId = "owned-thread";
  const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
  const wire = fakeEngine(() => receipt);
  try {
    await f.workspace.selectWorkspace();
    await f.workspace.getConversationHistory(scope);
    f.workspace.submitMessage(f.request);
    await waitForNotice(f, "turn");
    rawLiveTurn(wire, threadId);
    rawInterrupted(wire, threadId);
    await waitForNotice(f, "interrupted");
    const probe = fakeEngine(() => restored());
    wire.loseStart();
    f.workspace.submitMessage(followUp);
    await waitForNotice(f, "error");
    expect(f.event.mock.lastCall?.[0].event).toMatchObject({
      message: expect.stringMatching(/不会自动重试/),
    });
    expect(turnStarts(wire)).toHaveLength(2);
    expect(turnStarts(probe)).toHaveLength(0);
    expect(() =>
      f.workspace.submitMessage({ ...followUp, requestId: "new-id-same-source" }),
    ).toThrow(/已经尝试/);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(() => f.store.claimContinuation(threadId, "turn")).toThrow();
  } finally {
    await f.close();
  }
});

test("ephemeral Continue uses this window's live proof and requires a new chat after losing its receipt", async () => {
  const f = setup();
  const threadId = "a1000000-0000-4000-8000-000000000000";
  try {
    const local = await f.workspace.startLocalChat();
    const scope = { workspacePath: local.path };
    const cwd = join(
      f.scratchBase,
      readdirSync(f.scratchBase).find((name) => name.startsWith("chat-"))!,
    );
    const wire = fakeEngine(() => ({
      ...readOnlyReceipt(threadId, cwd),
      thread: { id: threadId, cwd, ephemeral: false },
    }));
    await f.workspace.getConversationHistory(scope);
    f.workspace.submitMessage({ ...f.request, ...scope, permissionMode: "read-only" });
    await waitForNotice(f, "turn");
    rawLiveTurn(wire, threadId);
    rawInterrupted(wire, threadId);
    await waitForNotice(f, "interrupted");
    wire.loseStart();
    const continuation = {
      permissionMode: "read-only" as const,
      ...scope,
      requestId: "private-continue",
      text: CONTINUE_PROMPT,
      expectedThreadId: threadId,
      continueFromTurnId: "turn",
    };
    f.workspace.submitMessage(continuation);
    await waitForNotice(f, "error");
    expect(f.event.mock.lastCall?.[0].event).toMatchObject({
      message: expect.stringMatching(/不会自动重试/),
    });
    expect(() =>
      f.workspace.submitMessage({ ...continuation, requestId: "private-retry" }),
    ).toThrow(/新聊天/);
    expect(turnStarts(wire)).toHaveLength(2);
    expect(spawn).toHaveBeenCalledTimes(1);
    // The registered-project ledger was not used for the ephemeral chat.
    expect(() => f.store.claimContinuation(threadId, "turn")).not.toThrow();
  } finally {
    await f.close();
  }
});

test("invalid ephemeral turn receipt closes the live engine and blocks sends until explicit new chat", async () => {
  const f = setup();
  try {
    const local = await f.workspace.startLocalChat();
    const scope = { workspacePath: local.path };
    const cwd = join(
      f.scratchBase,
      readdirSync(f.scratchBase).find((name) => name.startsWith("chat-"))!,
    );
    const threadId = "a1000000-0000-4000-8000-000000000001";
    const wire = fakeEngine(
      () => ({
        ...readOnlyReceipt(threadId, cwd),
        thread: { id: threadId, cwd, ephemeral: false },
      }),
      "",
    ); // Invalid receipt, but the engine remains connected until the host closes it.
    const closed = vi.fn();
    void wire.closed.then(closed);
    await f.workspace.getConversationHistory(scope);
    f.workspace.submitMessage({
      ...f.request,
      ...scope,
      expectedThreadId: null,
      permissionMode: "read-only",
    });
    await waitForNotice(f, "error");
    expect(f.event.mock.lastCall?.[0]).toMatchObject({
      ...scope,
      event: { recoveryStatus: "unknown", message: expect.stringMatching(/新聊天/) },
    });
    expect(closed).toHaveBeenCalledOnce();
    expect(f.workspace.getWorkspace()).toEqual(local);
    expect(f.workspace.concurrency.state()).toMatchObject({ busy: false, locked: false });
    for (const expectedThreadId of [threadId, null, undefined]) {
      expect(() =>
        f.workspace.submitMessage({
          ...f.request,
          ...scope,
          expectedThreadId,
          requestId: `blocked-${expectedThreadId}`,
        }),
      ).toThrow(/新聊天/);
    }
    await expect(f.workspace.getConversationHistory(scope)).rejects.toThrow(/新聊天/);
    await expect(f.workspace.sendMessage("do not silently reopen")).rejects.toThrow(/新聊天/);
    expect(
      wire.requests
        .filter(({ method }) => method.startsWith("thread/"))
        .map(({ method }) => method),
    ).toEqual(["thread/start"]);
    expect(turnStarts(wire)).toHaveLength(1);
    expect(spawn).toHaveBeenCalledTimes(1);

    const next = await f.workspace.startLocalChat();
    expect(next.path).not.toBe(local.path);
    const nextCwd = join(
      f.scratchBase,
      readdirSync(f.scratchBase).find(
        (name) => name.startsWith("chat-") && join(f.scratchBase, name) !== cwd,
      )!,
    );
    expect(nextCwd).not.toBe(cwd);
    const nextId = "a1000000-0000-4000-8000-000000000002";
    const replacement = fakeEngine(() => ({
      ...readOnlyReceipt(nextId, nextCwd),
      thread: { id: nextId, cwd: nextCwd, ephemeral: false },
    }));
    expect(spawn).toHaveBeenCalledTimes(1); // Opening the chat does not send anything.
    await f.workspace.getConversationHistory({ workspacePath: next.path });
    f.workspace.submitMessage({
      workspacePath: next.path,
      requestId: "explicit-fresh-request",
      permissionMode: "read-only",
      expectedThreadId: null,
      text: "explicit new chat prompt",
    });
    await waitForNotice(f, "turn");
    expect(
      replacement.requests.find(({ method }) => method === "thread/start")?.params,
    ).toMatchObject({
      cwd: nextCwd,
      ephemeral: false,
    });
    expect(replacement.requests.some(({ method }) => method === "thread/resume")).toBe(false);
    expect(turnStarts(replacement)).toMatchObject([
      {
        params: { threadId: nextId, input: [{ type: "text", text: "explicit new chat prompt" }] },
      },
    ]);
    replacement.send({
      method: "turn/completed",
      params: { threadId: nextId, turn: { id: "turn", status: "completed" } },
    });
    await waitForNotice(f, "completed");
  } finally {
    await f.close();
  }
});

test("refuse scratch inside an already registered ancestor without changing the selected target", async () => {
  const f = setup();
  try {
    const before = f.workspace.getWorkspace();
    f.store.select(f.root);
    await expect(f.workspace.startLocalChat()).rejects.toThrow();
    expect(f.workspace.getWorkspace()).toEqual(before);
    expect(existsSync(f.scratchBase)).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

test.each([
  ["thread/read", "completed"],
  ["thread/read", "failed"],
  ["thread/resume", "completed"],
  ["thread/resume", "failed"],
] as const)(
  "Continue revokes live proof after %s contradicts the interrupted source with %s",
  async (stage, status) => {
    const f = setup();
    const threadId = "018fc16b-1c00-7000-8000-000000000903";
    const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
    const wire = fakeEngine(() => receipt);
    try {
      await f.workspace.selectWorkspace();
      await f.workspace.getConversationHistory(scope);
      wire.beforeTurnReceipt(() => rawLiveTurn(wire, threadId));
      f.workspace.submitMessage(f.request);
      await waitForNotice(f, "turn");
      rawInterrupted(wire, threadId);
      await waitForNotice(f, "interrupted");
      if (stage === "thread/resume") {
        fakeEngine(() => restored());
        await f.workspace.getConversationHistory(scope);
        fakeEngine(() => restored());
      }
      const conflict = fakeEngine(() => {
        const result = restored();
        return {
          ...result,
          thread: { ...result.thread, turns: [{ ...result.thread.turns[0], status }] },
        };
      });
      f.workspace.submitMessage(followUp);
      await waitForNotice(f, "error");
      expect(conflict.requests.some(({ method }) => method === stage)).toBe(true);
      expect(turnStarts(conflict)).toHaveLength(0);
      const retry = { ...followUp, requestId: "manual-retry" };
      expect(() => f.workspace.submitMessage(retry)).toThrow(/最近一次中断/);
      if (stage === "thread/read") {
        const refresh = fakeEngine(() => restored());
        await f.workspace.getConversationHistory(scope);
        expect(refresh.requests.at(-1)?.method).toBe("thread/read");
        expect(() => f.workspace.submitMessage(retry)).toThrow(/最近一次中断/);
      }
      expect(turnStarts(wire)).toHaveLength(1);
      expect(() => f.store.claimContinuation(threadId, "turn")).not.toThrow();
    } finally {
      await f.close();
    }
  },
);

test.each(["missing", "other thread", "other turn", "other workspace"])(
  "a %s preflight result blocks only this Continue attempt",
  async (scenario) => {
    const f = setup();
    const threadId = "018fc16b-1c00-7000-8000-000000000904";
    const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
    const wire = fakeEngine(() => receipt);
    try {
      await f.workspace.selectWorkspace();
      await f.workspace.getConversationHistory(scope);
      wire.beforeTurnReceipt(() => rawLiveTurn(wire, threadId));
      f.workspace.submitMessage(f.request);
      await waitForNotice(f, "turn");
      rawInterrupted(wire, threadId);
      await waitForNotice(f, "interrupted");
      const probe = fakeEngine(() => {
        if (scenario === "missing") return undefined;
        const { thread } = restored();
        return {
          thread: {
            ...thread,
            ...(scenario === "other thread" && { id: "foreign" }),
            ...(scenario === "other workspace" && { cwd: f.other }),
            turns: [historyTurn(scenario === "other turn" ? "foreign" : "turn", "completed")],
          },
        };
      });
      f.workspace.submitMessage(followUp);
      await waitForNotice(f, "error");
      expect(probe.requests.at(-1)?.method).toBe("thread/read");
      expect(turnStarts(wire)).toHaveLength(1);
      const retry = fakeEngine(() => restored());
      f.workspace.submitMessage({ ...followUp, requestId: "manual-retry" });
      await waitForNotice(f, "turn");
      expect(retry.requests.at(-1)?.method).toBe("thread/read");
      expect(turnStarts(wire)).toHaveLength(2);
      rawInterrupted(wire, threadId);
      await waitForNotice(f, "interrupted");
    } finally {
      await f.close();
    }
  },
);

test("an empty resume history requires another preflight and resume before manual Continue", async () => {
  const f = setup();
  const threadId = "018fc16b-1c00-7000-8000-000000000905";
  const { scope, receipt, restored, followUp } = recoveryFixture(f, threadId);
  const wire = fakeEngine(() => receipt);
  try {
    await f.workspace.selectWorkspace();
    await f.workspace.getConversationHistory(scope);
    wire.beforeTurnReceipt(() => rawLiveTurn(wire, threadId));
    f.workspace.submitMessage(f.request);
    await waitForNotice(f, "turn");
    rawInterrupted(wire, threadId);
    await waitForNotice(f, "interrupted");
    fakeEngine(() => restored());
    await f.workspace.getConversationHistory(scope);
    fakeEngine(() => restored());
    const empty = fakeEngine(() => ({ ...receipt, thread: { ...restored().thread, turns: [] } }));
    f.workspace.submitMessage(followUp);
    await waitForNotice(f, "error");
    expect(empty.requests.at(-1)?.method).toBe("thread/resume");
    expect(turnStarts(empty)).toHaveLength(0);
    const probe = fakeEngine(() => restored());
    const retry = fakeEngine(() => restored(), "continued");
    f.workspace.submitMessage({ ...followUp, requestId: "manual-retry" });
    await waitForNotice(f, "turn");
    expect(probe.requests.at(-1)?.method).toBe("thread/read");
    expect(turnStarts(empty)).toHaveLength(0);
    expect(turnStarts(retry)).toHaveLength(1);
    rawInterrupted(retry, threadId, "continued");
    await waitForNotice(f, "interrupted");
  } finally {
    await f.close();
  }
});
