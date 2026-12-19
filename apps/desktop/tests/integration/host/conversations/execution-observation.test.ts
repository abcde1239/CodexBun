import { mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { createDiagnostics } from "@host/app/observability/diagnostics.ts";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import * as projectThreads from "@host/codex/threads/projectThreads.ts";
import { readExecutionRecord } from "@host/orchestration/execution/executionRecord.ts";
import {
  registerMobileExecutionTrace,
  type ExecutionObservation,
} from "@host/orchestration/execution/observation.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createWorkspaceNavigation } from "@host/workspace/lanes/workspaceNavigation.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createMainChatExecution } from "@host/workspace/turns/mainChatExecution.ts";
import { createTurnCommands } from "@host/workspace/turns/turnCommands.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "0198eb48-8953-7f24-9acc-000000000051";
type Mode = "off" | "enabled" | "saturated" | "revoked" | "export failure";

async function replay(mode: Mode, workspacePath: string, registry: string) {
  const diagnostics = createDiagnostics(
    mode === "saturated" ? { captureSize: 2, traceCapacity: 1 } : {},
  );
  if (mode !== "off") diagnostics.setEnabled(true);
  const observations: ExecutionObservation[] = [];
  const observe = (event: ExecutionObservation) => {
    observations.push(event);
    diagnostics.readExecutionObserver()?.(event);
  };
  const messages: DesktopConversationEvent[] = [];
  const inputs: object[] = [];
  const responses: unknown[] = [];
  let server!: Parameters<typeof openAppServer>[0];
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    if (options.conversation) server = options;
    return {
      async request(method, params) {
        const receipt = readOnlyReceipt(threadId, workspacePath);
        if (method === "thread/start")
          return {
            ...receipt,
            approvalPolicy: "on-request",
            sandbox: {
              type: "workspaceWrite",
              writableRoots: [],
              networkAccess: false,
              excludeTmpdirEnvVar: true,
              excludeSlashTmp: true,
            },
          };
        if (method === "thread/resume")
          return { ...receipt, thread: { ...receipt.thread, turns: [] } };
        if (method === "turn/start") {
          inputs.push(params);
          return { turn: { id: `turn-${inputs.length}` } };
        }
        throw Error(`Unexpected engine request: ${method}`);
      },
      async close() {},
    };
  });
  const lane = createWorkspaceRuntime(
    async () => [workspacePath],
    {
      onEvent() {},
      readExecutionObserver: () => (diagnostics.status().enabled ? observe : undefined),
    },
    (message) => messages.push(message),
    createThreadStore(registry),
  );
  const commands = createTurnCommands(lane, createMainChatExecution(lane));
  const navigation = createWorkspaceNavigation(lane);
  const route = { workspacePath, requestId: "original" };
  const turn = { threadId, turnId: "turn-1" };
  const owner = { ...route, ...turn };
  const send = (method: string, params: Packet["params"]) =>
    server.onNotification({ method, params });
  const finish = (index: number, status = "completed") =>
    send("turn/completed", {
      threadId,
      turn: { id: `turn-${index}`, status, durationMs: index * 10 },
    });
  const waitForTurn = async (index: number) => {
    await vi.waitFor(() =>
      expect(
        lane.state.active?.turnId,
        JSON.stringify(messages.filter((m) => m.event.type === "error")),
      ).toBe(`turn-${index}`),
    );
  };
  try {
    await navigation.selectWorkspace();
    await navigation.getConversationHistory({ workspacePath });
    const input = {
      ...route,
      expectedThreadId: null,
      text: "private prompt",
      permissionMode: "request-approval" as const,
    };
    const trace = vi.fn((_key: number) => {
      if (mode === "saturated") throw Error("delivery telemetry unavailable");
    });
    if (mode !== "off") registerMobileExecutionTrace(input, trace);
    commands.submitMessage(input, "mobile");
    await waitForTurn(1);
    for (const id of ["B", "C", "removed", "abandoned"])
      commands.queueMessage({ ...owner, queuedRequestId: id, text: `private ${id}` });
    commands.editQueuedMessage({ ...owner, queuedRequestId: "C", action: "up" });
    commands.cancelQueuedMessage({ ...owner, queuedRequestId: "removed" });
    if (mode === "revoked") diagnostics.setEnabled(false);
    const archive = `${registry}.zip`;
    if (mode === "export failure") {
      writeFileSync(archive, "existing file");
      await expect(diagnostics.export({}, archive)).resolves.toEqual({ status: "failed" });
      expect(readFileSync(archive, "utf8")).toBe("existing file");
    }
    const compact = { type: "contextCompaction", id: "compact" };
    send("item/started", { ...turn, item: compact });
    send("item/completed", { ...turn, item: compact });
    const command = {
      id: "cmd",
      type: "commandExecution",
      command: "echo fixture",
      cwd: workspacePath,
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    const params = {
      ...turn,
      itemId: command.id,
      command: command.command,
      cwd: workspacePath,
      kind: "command",
      environmentId: "local",
      availableDecisions: ["accept", "decline"],
    };
    server.onCommandApproval!(
      { id: "cmd-approval", method: "item/commandExecution/requestApproval", params },
      (decision) => responses.push(decision),
      new AbortController().signal,
    );
    await vi.waitFor(() =>
      expect(messages.some((m) => m.event.type === "commandApprovalRequested")).toBe(true),
    );
    const approval = messages
      .map((m) => m.event)
      .find((e) => e.type === "commandApprovalRequested")!;
    commands.decideCommandApproval({
      ...owner,
      itemId: approval.itemId,
      approvalKey: approval.approvalKey,
      decision: "accept",
    });
    await vi.waitFor(() => expect(responses).toEqual(["accept"]));
    send("item/started", { ...turn, item: command });
    send("item/completed", {
      ...turn,
      item: { ...command, status: "completed", exitCode: 0, aggregatedOutput: "private result" },
    });
    const patch = { ...turn, itemId: "patch" };
    send("item/fileChange/patchUpdated", {
      ...patch,
      changes: [{ path: "private.txt", kind: { type: "add" }, diff: "private" }],
    });
    server.onFileApproval!(
      { id: "file-approval", method: "item/fileChange/requestApproval", params: patch },
      (decision) => responses.push(decision),
    );
    const file = messages.map((m) => m.event).find((e) => e.type === "fileApprovalRequested")!;
    expect(file).toBeDefined();
    commands.decideFileApproval({
      ...owner,
      itemId: file.itemId,
      approvalKey: file.approvalKey,
      decision: "decline",
    });
    expect(responses).toEqual(["accept", "decline"]);
    // A server-side resolution is not an observed approval or denial.
    const resolved = { ...turn, itemId: "resolved" };
    send("item/fileChange/patchUpdated", {
      ...resolved,
      changes: [{ path: "private.txt", kind: { type: "add" }, diff: "private" }],
    });
    server.onFileApproval!(
      { id: "server-resolved", method: "item/fileChange/requestApproval", params: resolved },
      (decision) => responses.push(decision),
    );
    send("serverRequest/resolved", { threadId, requestId: "server-resolved" });
    expect(responses).toEqual(["accept", "decline"]);
    finish(1);
    await waitForTurn(2);
    const next = lane.state.active!;
    // The desktop RPC enqueues the follow-up, but the runtime retains the
    // mobile policy origin when transferring the reserved lane.
    expect(next.origin).toBe("mobile");
    expect(readExecutionRecord(next).host.origin).toBe("desktop");
    finish(2);
    await waitForTurn(3);
    finish(3, "interrupted");
    await vi.waitFor(() => expect(lane.state.active).toBeUndefined());
    expect(inputs).toHaveLength(3);
    expect(inputs).toMatchObject(
      ["private prompt", "private C", "private B"].map((text) => ({
        threadId,
        input: [{ type: "text", text }],
      })),
    );
    const events = messages.map(({ requestId, event }) => [requestId, event.type]);
    const commandEvents = messages.flatMap(({ event }) =>
      event.type === "commandStarted" || event.type === "commandCompleted" ? [event] : [],
    );
    expect(commandEvents).toMatchObject([
      { itemId: command.id, command: command.command, status: "inProgress" },
      { itemId: command.id, command: command.command, status: "completed", exitCode: 0 },
    ]);
    expect(
      events.filter(([, type]) =>
        [
          "turn",
          "commandStarted",
          "commandCompleted",
          "completed",
          "interrupted",
          "queuedMessageStarting",
          "queuedMessageAbandoned",
        ].includes(type),
      ),
    ).toEqual([
      ["original", "turn"],
      ["original", "commandStarted"],
      ["original", "commandCompleted"],
      ["original", "completed"],
      ["C", "queuedMessageStarting"],
      ["C", "turn"],
      ["C", "completed"],
      ["B", "queuedMessageStarting"],
      ["B", "turn"],
      ["B", "interrupted"],
      ["abandoned", "queuedMessageAbandoned"],
    ]);
    const seen = (kind: ExecutionObservation["kind"]) =>
      observations.filter((e) => e.kind === kind);
    if (mode === "off") {
      expect(observations).toEqual([]);
      expect(trace).not.toHaveBeenCalled();
    } else {
      const keys = seen("submitted").map((e) => e.traceKey);
      expect(trace).toHaveBeenCalledExactlyOnceWith(keys[0]);
      expect(JSON.stringify(observations)).not.toMatch(/private|echo fixture|0198eb48/);
      if (mode === "revoked") {
        expect(keys).toHaveLength(1);
        expect(seen("terminal")).toEqual([]);
      } else {
        expect(keys).toHaveLength(3);
        expect(new Set(keys).size).toBe(3);
        expect(seen("submitted").map((e) => e.origin)).toEqual(["mobile", "desktop", "desktop"]);
        expect(seen("accepted").map((e) => e.origin)).toEqual(["mobile", "desktop", "desktop"]);
        for (const event of [...seen("queued"), ...seen("dispatched")])
          expect(event.origin).toBe("desktop");
        expect(seen("accepted").map((e) => e.traceKey)).toEqual(keys);
        expect(seen("terminal").map((e) => [e.traceKey, e.outcome])).toEqual([
          [keys[0], "completed"],
          [keys[1], "completed"],
          [keys[2], "interrupted"],
        ]);
        const [b, c, removed, abandoned] = seen("queued").map((e) => e.queueCorrelationKey);
        expect([b, c, removed, abandoned]).toEqual(Array(4).fill(expect.any(Number)));
        expect(new Set([b, c, removed, abandoned]).size).toBe(4);
        expect(
          seen("queued").map((e) => [e.parentTraceKey, e.queueCorrelationKey, e.outcome]),
        ).toEqual([
          [keys[0], b, undefined],
          [keys[0], c, undefined],
          [keys[0], removed, undefined],
          [keys[0], abandoned, undefined],
          [keys[0], removed, "cancelled"],
          [keys[0], abandoned, "cancelled"],
        ]);
        expect(
          seen("dispatched").map((e) => [e.parentTraceKey, e.traceKey, e.queueCorrelationKey]),
        ).toEqual([
          [keys[0], keys[1], c],
          [keys[0], keys[2], b],
        ]);
        for (const event of [...seen("queued"), ...seen("dispatched")])
          expect(event.operationId).toBeUndefined();
        expect(seen("compaction").map((e) => e.phase)).toEqual(["start", "end"]);
        expect(seen("context")).toEqual([]);
        expect(
          seen("approval")
            .filter((e) => e.phase === "end")
            .map((e) => [e.operation, e.outcome]),
        ).toEqual([
          ["command", "success"],
          ["file", "denied"],
          ["file", undefined],
        ]);
        expect(
          seen("tool")
            .filter((e) => e.operation === "command")
            .map((e) => e.phase),
        ).toEqual(["start", "end"]);
      }
    }
    if (mode === "enabled" || mode === "saturated") {
      await expect(diagnostics.export({}, archive, { includeDetails: true })).resolves.toEqual({
        status: "exported",
      });
      const contents = unzipSync(readFileSync(archive));
      const text = (file: string) => new TextDecoder().decode(contents[file]);
      const manifest = JSON.parse(text("manifest.json"));
      if (mode === "saturated") {
        expect(manifest.detailWindow.overwrittenBeforeSnapshot).toBeGreaterThan(0);
      } else {
        expect(manifest.loss).toMatchObject({ pendingQueue: 0, incomplete: 0, correlation: 0 });
        const metrics = text("metrics.jsonl")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(metrics).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ metric: "logical_submissions", count: 3, accepted: 3 }),
            expect.objectContaining({ metric: "queue_wait_ms", count: 2, cancelled: 2 }),
            expect.objectContaining({ metric: "context_compaction_ms", count: 1 }),
            expect.objectContaining({
              metric: "approvals",
              outcomes: expect.objectContaining({ success: 1, denied: 1, unknown: 1 }),
            }),
          ]),
        );
        const spans = text("spans.jsonl")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        const parent = spans.find((row) => row.kind === "submitted").trace;
        const queued = spans.filter((row) => row.kind === "queued" && !row.outcome);
        const dispatched = spans.filter((row) => row.kind === "dispatched");
        expect(spans.find((row) => row.trace === parent).origin).toBe("mobile");
        expect([...queued, ...dispatched].map((row) => row.origin)).toEqual(
          Array(queued.length + dispatched.length).fill("desktop"),
        );
        expect(dispatched.map((row) => [row.parent, row.queue])).toEqual([
          [parent, queued[1].queue],
          [parent, queued[0].queue],
        ]);
      }
    }
    return { inputs, responses, events, commandEvents };
  } finally {
    diagnostics.setEnabled(false);
    await lane.close();
  }
}

test("real approvals, commands and reordered FIFO stay identical across diagnostic states", async () => {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-observation-")));
  const workspacePath = join(root, "project");
  mkdirSync(workspacePath);
  try {
    const off = await replay("off", workspacePath, join(root, "off"));
    for (const mode of ["enabled", "saturated", "revoked", "export failure"] as const)
      expect(await replay(mode, workspacePath, join(root, mode))).toEqual(off);
  } finally {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test.each(["recovery", "terminal"] as const)(
  "an accepted turn's late %s cannot cross diagnostic generations",
  async (cause) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-observation-")));
    const workspacePath = join(root, "project");
    mkdirSync(workspacePath);
    vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
    const diagnostics = createDiagnostics();
    diagnostics.setEnabled(true);
    const messages: DesktopConversationEvent[] = [];
    const lane = createWorkspaceRuntime(
      async () => [workspacePath],
      { onEvent() {}, readExecutionObserver: diagnostics.readExecutionObserver },
      (message) => messages.push(message),
      createThreadStore(join(root, "registry")),
    );
    const commands = createTurnCommands(lane, createMainChatExecution(lane));
    const nav = createWorkspaceNavigation(lane);
    const recovered = Promise.withResolvers<"completed">();
    const read = vi
      .spyOn(projectThreads, "readProjectTurnOutcome")
      .mockReturnValue(recovered.promise);
    let server!: Parameters<typeof openAppServer>[0];
    let turns = 0;
    vi.mocked(openAppServer).mockImplementation(async (opts) => {
      if (opts.conversation) server = opts;
      return {
        async request(method) {
          const receipt = readOnlyReceipt(threadId, workspacePath);
          if (method === "thread/start" || method === "thread/resume" || method === "thread/read") {
            return { ...receipt, thread: { ...receipt.thread, archived: false, turns: [] } };
          }
          if (method === "turn/start") return { turn: { id: `turn-${++turns}` } };
          throw Error(`Unexpected engine request: ${method}`);
        },
        async close() {},
      };
    });
    const finish = (id: string) =>
      server.onNotification({
        method: "turn/completed",
        params: { threadId, turn: { id, status: "completed" } },
      });
    const ready = (id: string) =>
      vi.waitFor(() => expect(lane.state.active?.turnId).toBe(id), { interval: 5 });
    const idle = () => vi.waitFor(() => expect(lane.state.active).toBeUndefined(), { interval: 5 });
    try {
      await nav.selectWorkspace();
      await nav.getConversationHistory({ workspacePath });
      commands.submitMessage({ workspacePath, requestId: "old", text: "original" });
      await ready("turn-1");
      const original = lane.state.active!;
      if (cause === "recovery") {
        server.onDisconnect(Error("Engine disconnected"));
        await vi.waitFor(() => expect(read).toHaveBeenCalledOnce(), { interval: 5 });
        expect(read.mock.calls[0].slice(3, 5)).toEqual([threadId, "turn-1"]);
      }
      diagnostics.setEnabled(false);
      diagnostics.setEnabled(true);
      if (cause === "recovery") recovered.resolve("completed");
      else finish("turn-1");
      await idle();
      if (cause === "recovery") {
        expect(readExecutionRecord(original).host.recoveredTerminal).toBe("completed");
        expect(readExecutionRecord(original).turn).not.toHaveProperty("status");
        expect(messages).toContainEqual(
          expect.objectContaining({
            requestId: "old",
            event: expect.objectContaining({ type: "error", recoveryStatus: "completed" }),
          }),
        );
      } else {
        expect(readExecutionRecord(original).turn?.status).toBe("completed");
        expect(read).not.toHaveBeenCalled();
      }
      commands.submitMessage({ workspacePath, requestId: "new", text: "fresh" });
      await ready("turn-2");
      finish("turn-2");
      await idle();

      const archive = join(root, "fresh.zip");
      await expect(diagnostics.export({}, archive, { includeDetails: true })).resolves.toEqual({
        status: "exported",
      });
      const contents = unzipSync(readFileSync(archive));
      const rows = (file: string) =>
        new TextDecoder()
          .decode(contents[file])
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      const spans = rows("spans.jsonl");
      expect(spans.map((row) => row.kind)).toEqual(["submitted", "accepted", "terminal"]);
      const trace = spans[0].trace;
      expect(trace).toBeTruthy();
      expect(spans.every((row) => row.trace === trace)).toBe(true);
      expect(rows("metrics.jsonl")).toContainEqual({
        metric: "logical_submissions",
        count: 1,
        accepted: 1,
        recovered: 0,
      });
    } finally {
      recovered.resolve("completed");
      read.mockRestore();
      diagnostics.setEnabled(false);
      await lane.close();
      vi.resetAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
