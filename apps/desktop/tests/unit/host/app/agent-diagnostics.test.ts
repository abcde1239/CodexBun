import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { listenChatBridge } from "@host/app/mobile/listenChatBridge.ts";
import type { MobileChatBridge } from "@host/app/mobile/chatBridge.ts";
import { assessExecution, assessmentRows } from "@host/app/observability/assessment.ts";
import { createCapture } from "@host/app/observability/capture.ts";
import { createDiagnostics } from "@host/app/observability/diagnostics.ts";
import { readCommandEvent } from "@host/codex/events/commandExecution.ts";
import { readToolDetail } from "@host/codex/events/toolDetails.ts";
import {
  createDesktopToolTurn,
  unavailableDesktopTool,
} from "@host/codex/turns/desktopToolProtocol.ts";
import {
  emitExecutionObservation,
  observeExecutionActivity,
  observeExecutionQueue,
} from "@host/orchestration/execution/observation.ts";

const directories: string[] = [];
async function directory() {
  const path = await mkdtemp(
    join(process.env.CODEXBUN_DIAGNOSTICS_TEST_OUTPUT ?? tmpdir(), "diagnostics-test-"),
  );
  directories.push(path);
  return path;
}
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});
async function archive(path: string) {
  const contents = unzipSync(await readFile(path));
  const text = (file: string) => new TextDecoder().decode(contents[file]);
  const rows = (file: string) =>
    text(file)
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((row) => JSON.parse(row));
  return {
    files: Object.keys(contents).sort(),
    text,
    rows,
    manifest: JSON.parse(text("manifest.json")),
  };
}

test("defaults off, never allocates a clock sample until consent, and revokes stale generation callbacks", async () => {
  const clock = vi.fn(() => 9);
  const service = createDiagnostics({ now: clock });
  const owner = {};
  expect(service.readExecutionObserver()).toBeUndefined();
  expect(
    await service.export(owner, () => {
      throw new Error("must not pick");
    }),
  ).toEqual({ status: "disabled" });
  expect(clock).not.toHaveBeenCalled();
  service.setEnabled(true);
  const stale = service.readExecutionObserver()!;
  stale({ kind: "submitted", origin: "mobile", traceKey: 1 });
  service.setEnabled(false);
  service.setEnabled(true);
  clock.mockClear();
  stale({ kind: "terminal", origin: "mobile", traceKey: 1, outcome: "failed" });
  expect(clock).not.toHaveBeenCalled();
  const target = join(await directory(), "reset.zip");
  expect(await service.export(owner, target)).toEqual({ status: "exported" });
  expect((await archive(target)).manifest.aggregateWindow.lastSequence).toBe(0);
});

test("deduplicates owned submissions across uses but keeps coincident request IDs and unrelated attempts separate", async () => {
  const service = createDiagnostics();
  service.setEnabled(true);
  const main = { origin: "desktop" as const, requestId: "SECRET_SAME_REQUEST" };
  const anotherWindow = { ...main };
  const side = { requestId: main.requestId, origin: "sidechat" as const };
  for (const facts of [main, main, anotherWindow, side]) {
    emitExecutionObservation(service.readExecutionObserver, facts, "submitted");
    emitExecutionObservation(service.readExecutionObserver, facts, "accepted");
  }
  const target = join(await directory(), "traces.zip");
  await service.export({}, target, { includeDetails: true });
  const exported = await archive(target);
  const rows = exported.rows("spans.jsonl");
  expect(rows).toHaveLength(6);
  expect(new Set(rows.map((row) => row.trace)).size).toBe(3);
  expect(exported.text("spans.jsonl")).not.toContain(main.requestId);
});

test("partitions attempt outcomes and uses explicit roles; overlap, unknown, and confirmed conflict stay distinct", () => {
  let time = 0;
  const capture = createCapture(() => time);
  const origin = "desktop" as const;
  const facts = { origin, traceKey: 1 };
  capture.record({ ...facts, kind: "submitted" });
  capture.record({ ...facts, kind: "accepted" });
  capture.record({ ...facts, kind: "approval", phase: "start", operationId: "approval" });
  time = 10;
  capture.record({ ...facts, kind: "question", phase: "start", operationId: "question" });
  time = 20;
  capture.record({
    ...facts,
    kind: "approval",
    phase: "end",
    operationId: "approval",
    outcome: "denied",
  });
  time = 40;
  capture.record({ ...facts, kind: "question", phase: "end", operationId: "question" });
  capture.record({
    ...facts,
    kind: "tool",
    phase: "end",
    operationId: "no-start",
    outcome: "unregistered",
  });
  for (const operationId of ["tool-a", "tool-b", "tool-c"]) {
    capture.record({
      ...facts,
      kind: "tool",
      phase: "start",
      operationId,
      attemptRole: operationId === "tool-a" ? "first" : undefined,
    });
    capture.record({
      ...facts,
      kind: "tool",
      phase: "end",
      operationId,
      outcome: operationId === "tool-a" ? "failed" : "success",
    });
  }
  capture.record({ ...facts, kind: "terminal", outcome: "unknown" });
  capture.record({ ...facts, kind: "reconciled", outcome: "completed", durationMs: 50 });
  capture.record({ ...facts, kind: "reconciled", outcome: "failed", durationMs: 47 });
  const metric = (name: string) => capture.snapshot().metrics.find((row) => row.metric === name);
  expect(metric("tool_success_rate")).toMatchObject({ numerator: 2, denominator: 3, started: 3 });
  expect(metric("unstarted_tool_outcomes")).toMatchObject({ outcomes: { unregistered: 1 } });
  expect(metric("first_tool_attempt_success_rate")).toMatchObject({ numerator: 0, denominator: 1 });
  expect(metric("retry_tool_attempt_success_rate")).toMatchObject({
    available: false,
    numerator: null,
    denominator: null,
  });
  expect(metric("user_wait_union_ms")).toMatchObject({ count: 1, sumMs: 40 });
  expect(metric("turn_fault_rate")).toMatchObject({ numerator: 0, denominator: 1 });
  capture.record({ ...facts, kind: "terminal", outcome: "conflict" });
  expect(metric("turn_fault_rate")).toMatchObject({ numerator: 0, denominator: 0, unresolved: 1 });
  expect(metric("retained_turn_duration_ms")).toMatchObject({ count: 0 });
});

test("archive defaults to aggregate, remaps each detail package, and excludes raw content", async () => {
  const folder = await directory();
  const service = createDiagnostics();
  service.setEnabled(true);
  const emit = service.readExecutionObserver()!;
  const malicious = {
    origin: "desktop" as const,
    traceKey: 8,
    requestId: "SECRET_REQUEST",
    workspacePath: "C:/SECRET_PATH",
    text: "SECRET_PROMPT",
    url: "https://SECRET_URL",
  };
  emit({ ...malicious, kind: "submitted" });
  emit({ ...malicious, kind: "tool", operationId: "SECRET_OPERATION", phase: "start" });
  const path = (name: string) => join(folder, `${name}.zip`);
  for (const name of ["aggregate", "first", "second"])
    expect(await service.export({}, path(name), { includeDetails: name !== "aggregate" })).toEqual({
      status: "exported",
    });
  expect((await archive(path("aggregate"))).files).toEqual(["manifest.json", "metrics.jsonl"]);
  const first = await archive(path("first"));
  const second = await archive(path("second"));
  expect(first.manifest.capabilities).toMatchObject({
    toolAttemptRoles: false,
    toolRegistrationOutcomes: false,
    contextPreparation: false,
  });
  expect(first.manifest.capabilities.executionKinds).toContain("compaction");
  expect(first.manifest.capabilities.executionKinds).not.toContain("context");
  expect(first.files).toEqual(["manifest.json", "metrics.jsonl", "spans.jsonl"]);
  expect(first.rows("spans.jsonl")[0].trace).not.toBe(second.rows("spans.jsonl")[0].trace);
  for (const name of first.files) expect(first.text(name)).not.toContain("SECRET_");
});

test("late picker cannot cross consent sessions; owners cannot cancel another export", async () => {
  const folder = await directory();
  const service = createDiagnostics();
  service.setEnabled(true);
  const owner = {};
  const pick = Promise.withResolvers<string>();
  const late = service.export(owner, () => pick.promise);
  expect(await service.export({}, join(folder, "other.zip"))).toEqual({ status: "busy" });
  expect(service.cancelExport({})).toBe(false);
  service.setEnabled(false);
  service.setEnabled(true);
  expect(await late).toEqual({ status: "cancelled" });
  pick.resolve(join(folder, "stale.zip"));
  const next = await service.export({}, join(folder, "new.zip"));
  expect(next).toEqual({ status: "exported" });
  expect(await readdir(folder)).toEqual(["new.zip"]);
});

test("ring overwrite during export is reported, and failed publication does not replace existing files", async () => {
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  let firstYield = true;
  const folder = await directory();
  const service = createDiagnostics({
    captureSize: 2,
    yieldTurn: async () => {
      if (!firstYield) return;
      firstYield = false;
      reached.resolve();
      await gate.promise;
    },
  });
  service.setEnabled(true);
  const emit = service.readExecutionObserver()!;
  const add = (traceKey: number) => emit({ kind: "submitted", origin: "desktop", traceKey });
  add(1);
  add(2);
  add(3);
  const path = join(folder, "truncated.zip");
  const writing = service.export({}, path, { includeDetails: true });
  await reached.promise;
  add(4);
  add(5);
  gate.resolve();
  expect(await writing).toEqual({ status: "exported" });
  const exported = await archive(path);
  expect(exported.manifest.detailWindow).toMatchObject({
    overwrittenBeforeSnapshot: 1,
    missingDuringExport: 2,
    completeForAggregateWindow: false,
  });
  expect(exported.rows("spans.jsonl")).toEqual([
    { sequence: 2, missing: true },
    { sequence: 3, missing: true },
  ]);
  expect(
    exported.rows("metrics.jsonl").find((row) => row.metric === "logical_submissions"),
  ).toMatchObject({ count: 3 });
  const existing = join(folder, "existing.zip");
  await writeFile(existing, "preserve");
  expect(await service.export({}, existing)).toEqual({ status: "failed" });
  expect(await readFile(existing, "utf8")).toBe("preserve");
  expect(await readdir(folder)).toEqual(["existing.zip", "truncated.zip"]);
});

test("stop cancels a write after the temporary file exists and leaves no artifacts", async () => {
  const folder = await directory();
  const owner = {};
  const gate = Promise.withResolvers<void>();
  const reached = Promise.withResolvers<void>();
  const service = createDiagnostics({
    yieldTurn: () => {
      reached.resolve();
      return gate.promise;
    },
  });
  service.setEnabled(true);
  const writing = service.export(owner, join(folder, "cancelled.zip"));
  await reached.promise;
  expect(await readdir(folder)).toHaveLength(1);
  service.setEnabled(false);
  gate.resolve();
  await service.drainExport(owner);
  expect(await writing).toEqual({ status: "cancelled" });
  expect(await readdir(folder)).toEqual([]);
});

test("offline scoring reports unknown dimensions and weights without assuming execution success is correctness", () => {
  const task = "1cc01ed5-b5d3-47fa-8c3e-ae78d22f6cad";
  const pass = { observed: "pass", source: "fixture" } as const;
  const fail = { observed: "fail", source: "manual" } as const;
  const unknown = { observed: "unknown" } as const;
  const input = {
    task,
    decisions: [
      { selection: fail, target: pass, parameters: pass },
      { selection: unknown, target: pass, parameters: pass },
    ],
    necessarySteps: [pass, fail, unknown],
    criteria: [
      { applicable: true, required: true, weight: 2, ...pass },
      { applicable: true, required: true, weight: 1, ...unknown },
    ],
  };
  expect(assessExecution(input)).toMatchObject({
    toolAccuracy: { value: 0, coverage: 0.5, unknown: 1 },
    missedSteps: { value: 0.5, unknown: 1 },
    taskCompletion: { lower: 2 / 3, upper: 1, mandatoryUnproven: 1, status: "incomplete" },
  });
  expect(JSON.parse(assessmentRows([{ ...input, criteria: [] }]))).toMatchObject({
    taskCompletion: { lower: null, status: "not-evaluable" },
  });
});

test("mobile host acknowledges only a fresh send, not a replay or a phone display", async () => {
  const service = createDiagnostics();
  service.setEnabled(true);
  const auth = "f".repeat(64);
  let fetch!: (request: Request) => Promise<Response>;
  vi.stubGlobal("Bun", {
    serve(options: { fetch: typeof fetch }) {
      fetch = options.fetch;
    },
  });
  const dispatch = vi.fn(async (_input: unknown, _commit?: unknown, _replay?: () => void) => ({
    status: "pending",
  }));
  dispatch.mockImplementationOnce(async () => ({ status: "pending" }));
  dispatch.mockImplementationOnce(async (_input, _commit, replay) => {
    replay?.();
    return { status: "pending" };
  });
  dispatch.mockRejectedValueOnce(new Error("SECRET_WIRE_ERROR"));
  listenChatBridge(
    auth,
    { dispatch } as unknown as MobileChatBridge,
    undefined,
    undefined,
    service.readExecutionObserver,
  );
  const post = () =>
    fetch(
      new Request("http://localhost/chat", {
        method: "POST",
        headers: { authorization: `Bearer ${auth}` },
        body: JSON.stringify({ action: "send", op: "SECRET_OP", text: "SECRET_INPUT" }),
      }),
    );
  expect((await post()).status).toBe(200);
  expect((await post()).headers.get("x-codexbun-replayed")).toBe("1");
  expect((await post()).status).toBe(409);
  const target = join(await directory(), "delivery.zip");
  expect(await service.export({}, target, { includeDetails: true })).toEqual({
    status: "exported",
  });
  const captured = await archive(target);
  expect(captured.rows("spans.jsonl")).toMatchObject([
    { kind: "delivery", origin: "mobile", outcome: "success", incomplete: true },
    { kind: "delivery", origin: "mobile", outcome: "failed", incomplete: true },
  ]);
  expect(captured.manifest.capabilities.mobileDisplayReceipt).toBe(false);
  expect(captured.text("spans.jsonl")).not.toContain("SECRET_");

  // A response from the revoked generation must not enter the next one.
  dispatch.mockImplementationOnce(async () => {
    service.setEnabled(false);
    service.setEnabled(true);
    return { status: "pending" };
  });
  expect((await post()).status).toBe(200);
  const next = join(await directory(), "next.zip");
  expect(await service.export({}, next)).toEqual({ status: "exported" });
  expect((await archive(next)).manifest.aggregateWindow.lastSequence).toBe(0);
});

test("connects queue and dispatch only by owned queue evidence and marks retired-trace events incomplete", () => {
  let now = 100;
  const capture = createCapture(() => now, 40, 2);
  const origin = "desktop" as const;
  capture.record({ kind: "queued", origin, operationId: "queue-owned", parentTraceKey: 90 });
  now += 25;
  capture.record({ kind: "submitted", origin, traceKey: 1 });
  capture.record({
    kind: "dispatched",
    origin,
    traceKey: 1,
    operationId: "queue-owned",
    parentTraceKey: 90,
  });
  capture.record({
    kind: "dispatched",
    origin,
    traceKey: 1,
    operationId: "queue-owned",
    parentTraceKey: 90,
  });
  capture.record({ kind: "submitted", origin, traceKey: 2 });
  capture.record({ kind: "submitted", origin, traceKey: 3 });
  capture.record({ kind: "submitted", origin, traceKey: 1 });
  const snapshot = capture.snapshot();
  expect(snapshot.traceEvictions).toBe(1);
  expect(snapshot.unlinked).toBe(1);
  expect(snapshot.metrics.find((row) => row.metric === "logical_submissions")).toMatchObject({
    count: 3,
  });
  expect(capture.read(1)?.queue).toBe(capture.read(3)?.queue);
  expect(capture.read(3)).toMatchObject({ durationMs: 25 });
  expect(capture.read(snapshot.upper)).toMatchObject({ incomplete: true, trace: undefined });
});

test("accepted turns only settle their own pending count, including out-of-order recovery and conflict", () => {
  const capture = createCapture(() => 0);
  const origin = "desktop" as const;
  const current = { origin, traceKey: 1 };
  const metric = (name: string) => capture.snapshot().metrics.find((row) => row.metric === name);
  capture.record({ ...current, kind: "submitted" });
  capture.record({ ...current, kind: "accepted" });
  capture.record({ origin, traceKey: 2, kind: "submitted" });
  capture.record({ origin, traceKey: 2, kind: "terminal", outcome: "rejected" });
  capture.record({ origin, traceKey: 3, kind: "terminal", outcome: "failed" });
  expect(metric("turn_fault_rate")).toMatchObject({
    accepted: 1,
    unresolved: 1,
    denominator: 0,
    outcomes: { rejected: 1, failed: 1 },
  });
  expect(capture.snapshot().incomplete).toBe(1);
  capture.record({ origin, traceKey: 3, kind: "accepted" });
  expect(metric("turn_fault_rate")).toMatchObject({
    accepted: 2,
    unresolved: 1,
    numerator: 1,
    denominator: 1,
  });
  for (const kind of ["reconciled", "reconciled", "terminal"] as const)
    capture.record({ ...current, kind, outcome: "completed" });
  expect(metric("logical_submissions")).toMatchObject({ recovered: 1 });
  expect(metric("turn_fault_rate")).toMatchObject({ unresolved: 0, denominator: 2 });
  capture.record({ ...current, kind: "terminal", outcome: "conflict" });
  capture.record({ ...current, kind: "reconciled", outcome: "completed" });
  expect(metric("logical_submissions")).toMatchObject({ recovered: 0 });
  expect(metric("turn_fault_rate")).toMatchObject({ unresolved: 1, denominator: 1 });
});

test("does not infer attempts from pending or declined items, retry order, registration or preparation", () => {
  let now = 0;
  const capture = createCapture(() => now);
  const facts = { origin: "desktop" as const, traceKey: 7 };
  capture.record({ ...facts, kind: "submitted" });
  const tool = {
    ...facts,
    kind: "tool" as const,
    operation: "file" as const,
    operationId: "pending",
  };
  capture.record({ ...tool, phase: "start" });
  expect(capture.snapshot().openStages).toBe(1);
  for (const operationId of ["deny", "independent", "other"]) {
    capture.record({ ...tool, operationId, phase: "start" });
    for (let i = 0; i < 2; i++)
      capture.record({
        ...tool,
        operationId,
        phase: "end",
        outcome: operationId === "deny" ? "denied" : "completed",
      });
  }
  capture.record({ ...facts, kind: "compaction", operationId: "context", phase: "start" });
  now = 12;
  capture.record({
    ...facts,
    kind: "compaction",
    operationId: "context",
    phase: "end",
    outcome: "completed",
  });
  const metric = (name: string) => capture.snapshot().metrics.find((row) => row.metric === name);
  expect(capture.read(3)?.item).toBe(capture.read(4)?.item);
  expect(capture.read(4)?.attempt).toBeUndefined();
  expect(metric("tool_success_rate")).toMatchObject({
    started: 4,
    pending: 1,
    notExecuted: 1,
    unknown: 0,
    numerator: 2,
    denominator: 2,
    operations: { file: 2 },
  });
  expect(metric("unstarted_tool_outcomes")).toMatchObject({
    outcomes: { denied: 1, unregistered: null },
  });
  for (const role of ["first", "retry"])
    expect(metric(`${role}_tool_attempt_success_rate`)).toMatchObject({
      available: false,
      denominator: null,
    });
  expect(metric("context_compaction_ms")).toMatchObject({ count: 1, sumMs: 12 });
  expect(metric("context_preparation_ms")).toEqual({
    metric: "context_preparation_ms",
    available: false,
  });
});

test("a cancellation removes only its original parent's queue row and never counts as dispatch", () => {
  let now = 0;
  const capture = createCapture(() => now);
  const row = { origin: "desktop" as const, operationId: "same-id" };
  for (const parentTraceKey of [1, 2]) capture.record({ ...row, kind: "queued", parentTraceKey });
  capture.record({ ...row, kind: "queued", parentTraceKey: 2, outcome: "cancelled" });
  expect(capture.snapshot().pendingQueue).toBe(1);
  expect(capture.read(3)?.queue).toBe(capture.read(2)?.queue);
  now = 14;
  capture.record({ ...row, kind: "submitted", traceKey: 3 });
  capture.record({ ...row, kind: "dispatched", parentTraceKey: 1, traceKey: 3 });
  expect(capture.read(5)?.queue).toBe(capture.read(1)?.queue);
  expect(capture.snapshot().pendingQueue).toBe(0);
  expect(capture.snapshot().metrics.find((row) => row.metric === "queue_wait_ms")).toMatchObject({
    count: 1,
    cancelled: 1,
    sumMs: 14,
  });
});

test("dynamic item failures from unregistered and oversized calls are not executed attempts", async () => {
  const capture = createCapture(() => 0);
  const ref = { threadId: "thread", turnId: "turn" };
  const facts = { conversation: { threadId: ref.threadId }, turnId: ref.turnId };
  const read = () => capture.record;
  const call = vi.fn(async () => ({ ok: true }));
  const session = createDesktopToolTurn(ref.threadId, new Set(["registered"]), call);
  const signal = new AbortController().signal;
  session.bind(ref.turnId);
  emitExecutionObservation(read, facts, "submitted");
  try {
    for (const [id, tool, args] of [
      ["unregistered", "unregistered", {}],
      ["oversized", "registered", { text: "x".repeat(100_000) }],
      ["invoked", "registered", {}],
    ] as const) {
      const item = { id, tool, type: "dynamicToolCall", arguments: args };
      const start = readToolDetail("item/started", { item }, ref.threadId, ref.turnId)!;
      observeExecutionActivity(read, facts, start);
      const result = await session.request({ ...ref, callId: id, tool, arguments: args }, signal);
      if (id === "invoked") expect(result.success).toBe(true);
      else expect(result).toBe(unavailableDesktopTool);
      const end = readToolDetail(
        "item/completed",
        { item: { ...item, ...result, status: result.success ? "completed" : "failed" } },
        ref.threadId,
        ref.turnId,
      )!;
      observeExecutionActivity(read, facts, end);
      observeExecutionActivity(read, facts, end);
    }
    expect(call).toHaveBeenCalledOnce();
    for (const sequence of [3, 5]) {
      expect(capture.read(sequence)).toMatchObject({
        kind: "tool",
        phase: "end",
        outcome: "unknown",
        incomplete: true,
      });
      expect(capture.read(sequence)?.attempt).toBeUndefined();
    }
    const { metrics, openStages, correlationLoss } = capture.snapshot();
    expect(openStages).toBe(0);
    expect(correlationLoss).toBe(2);
    expect(metrics.find((row) => row.metric === "tool_success_rate")).toMatchObject({
      numerator: 1,
      denominator: 1,
      started: 3,
      unknown: 2,
      pending: 0,
      outcomes: { failed: 0 },
    });
    expect(metrics.find((row) => row.metric === "unstarted_tool_outcomes")).toMatchObject({
      outcomes: { unregistered: null },
    });
  } finally {
    session.close();
  }
});

test("only confirmed command executions enter the attempt rate, with no command payload", () => {
  const capture = createCapture(() => 0);
  const ref = { threadId: "thread", turnId: "turn" };
  const facts = { conversation: { threadId: ref.threadId }, turnId: ref.turnId };
  const observe = vi.fn(capture.record);
  const read = () => observe;
  emitExecutionObservation(read, facts, "submitted");
  const provisioning =
    "Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback";
  const cases = [
    ["zero", "completed", 0, "private output", "completed", true],
    ["nonzero", "completed", 7, "private output", "failed", true],
    ["provisioning", "failed", -1, provisioning, "rejected", false],
    ["ordinary-negative", "failed", -1, `private: ${provisioning}`, "failed", true],
    ["explicit-failure", "failed", undefined, "private output", "failed", true],
    ["decline", "declined", null, "private output", "denied", false],
    ["no-receipt", "completed", undefined, "private output", "unknown", false],
  ] as const;
  for (const [
    index,
    [id, status, exitCode, aggregatedOutput, outcome, attempted],
  ] of cases.entries()) {
    const item = { id, type: "commandExecution", command: "private command", cwd: "private cwd" };
    const start = readCommandEvent(
      "item/started",
      { item: { ...item, status: "inProgress" } },
      ref.threadId,
      ref.turnId,
    )!;
    const end = readCommandEvent(
      "item/completed",
      { item: { ...item, status, exitCode, aggregatedOutput } },
      ref.threadId,
      ref.turnId,
    )!;
    observeExecutionActivity(read, facts, start);
    observeExecutionActivity(read, facts, end);
    const span = capture.read(3 + index * 2);
    expect(span).toMatchObject({ kind: "tool", operation: "command", phase: "end", outcome });
    expect(span?.attempt !== undefined).toBe(attempted);
    if (outcome === "unknown") expect(span?.incomplete).toBe(true);
  }
  const { metrics, openStages } = capture.snapshot();
  expect(openStages).toBe(0);
  expect(metrics.find((row) => row.metric === "tool_success_rate")).toMatchObject({
    numerator: 1,
    denominator: 4,
    started: 7,
    notExecuted: 2,
    unknown: 1,
    outcomes: { completed: 1, failed: 3 },
  });
  expect(metrics.find((row) => row.metric === "unstarted_tool_outcomes")).toMatchObject({
    outcomes: { denied: 1, rejected: 1 },
  });
  expect(JSON.stringify(observe.mock.calls)).not.toMatch(/private|provisioning service|exitCode/);
});

test("command diagnostics do not inspect output without a current bound observer", () => {
  const facts = { conversation: { threadId: "thread" }, turnId: "turn" };
  const registered = vi.fn();
  const newer = vi.fn();
  const output = vi.fn(() => "");
  const completed = readCommandEvent(
    "item/completed",
    {
      item: {
        id: "command",
        type: "commandExecution",
        command: "echo fixture",
        cwd: "fixture",
        status: "completed",
        exitCode: 0,
      },
    },
    "thread",
    "turn",
  )!;
  Object.defineProperty(completed, "aggregatedOutput", { get: output });

  observeExecutionActivity(() => undefined, facts, completed);
  observeExecutionActivity(() => registered, facts, completed);
  emitExecutionObservation(() => registered, facts, "submitted");
  observeExecutionActivity(() => newer, facts, completed);
  expect(output).not.toHaveBeenCalled();
  expect(registered).toHaveBeenCalledTimes(1);
  expect(newer).not.toHaveBeenCalled();

  observeExecutionActivity(() => registered, facts, completed);
  expect(output).toHaveBeenCalledOnce();
  expect(registered).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: "completed" }));
});

test("live queue correlation uses the actual row, not its external ID or a repeated enqueue", () => {
  const capture = createCapture(() => 0);
  const emit = vi.fn(capture.record);
  const read = () => emit;
  const parent = {};
  const rawId = vi.fn(() => "same-external-id");
  const first = {
    get id() {
      return rawId();
    },
  };
  const other = {
    get id() {
      return rawId();
    },
  };
  emitExecutionObservation(read, parent, "submitted");
  observeExecutionQueue(read, "queued", first, parent);
  observeExecutionQueue(read, "queued", first, parent);
  observeExecutionQueue(read, "queued", other, parent);
  expect(capture.snapshot().pendingQueue).toBe(2);

  const token = capture.read(2)?.queue;
  expect(capture.read(3)?.queue).not.toBe(token);
  observeExecutionQueue(read, "cancelled", other, parent);
  const sent = {};
  emitExecutionObservation(read, sent, "submitted");
  observeExecutionQueue(read, "dispatched", first, sent);
  observeExecutionQueue(read, "queued", first, parent);
  const replay = {};
  emitExecutionObservation(read, replay, "submitted");
  observeExecutionQueue(read, "dispatched", first, replay);
  expect(capture.read(6)).toMatchObject({ kind: "dispatched", queue: token });
  expect(capture.read(8)).toMatchObject({ kind: "dispatched", queue: undefined, incomplete: true });
  expect(capture.snapshot()).toMatchObject({ upper: 8, pendingQueue: 0 });
  expect(capture.snapshot().metrics.find((row) => row.metric === "queue_wait_ms")).toMatchObject({
    count: 1,
    cancelled: 1,
  });
  expect(rawId).not.toHaveBeenCalled();
});

test("revocation prevents an old queue row from claiming a new generation's pending row", async () => {
  const diagnostics = createDiagnostics();
  const read = diagnostics.readExecutionObserver;
  const oldParent = {};
  const oldRow = { id: "same-id" };
  diagnostics.setEnabled(true);
  emitExecutionObservation(read, oldParent, "submitted");
  observeExecutionQueue(read, "queued", oldRow, oldParent);
  diagnostics.setEnabled(false);
  diagnostics.setEnabled(true);

  const parent = {},
    dispatchedOld = {},
    dispatchedNew = {};
  const newRow = { id: oldRow.id };
  emitExecutionObservation(read, parent, "submitted");
  observeExecutionQueue(read, "queued", newRow, parent);
  // Neither retrying the old object with a new parent nor dispatching it may link.
  observeExecutionQueue(read, "queued", oldRow, parent);
  emitExecutionObservation(read, dispatchedOld, "submitted");
  observeExecutionQueue(read, "dispatched", oldRow, dispatchedOld);
  emitExecutionObservation(read, dispatchedNew, "submitted");
  observeExecutionQueue(read, "dispatched", newRow, dispatchedNew);
  observeExecutionQueue(read, "queued", oldRow, parent);

  const path = join(await directory(), "queue-generation.zip");
  await expect(diagnostics.export({}, path)).resolves.toEqual({ status: "exported" });
  const contents = unzipSync(await readFile(path));
  const lines = new TextDecoder().decode(contents["metrics.jsonl"]).trim().split("\n");
  expect(lines.map((line) => JSON.parse(line))).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ metric: "queue_wait_ms", count: 1, cancelled: 0 }),
    ]),
  );
  const manifest = JSON.parse(new TextDecoder().decode(contents["manifest.json"]));
  expect(manifest.loss).toMatchObject({ pendingQueue: 0, correlation: 1 });
});

test("internal queue tokens cannot claim legacy entries, or entries scoped to a different parent", () => {
  const capture = createCapture(() => 0);
  const common = { kind: "queued", origin: "desktop", parentTraceKey: 8 } as const;
  const legacy = { ...common, operationId: "11" };
  const owned = { ...common, queueCorrelationKey: 11 };
  capture.record(legacy);
  capture.record(owned);
  capture.record({ ...owned, parentTraceKey: 9, outcome: "cancelled" });
  expect(capture.snapshot().pendingQueue).toBe(2);
  capture.record({ ...legacy, outcome: "cancelled" });
  expect(capture.read(4)?.queue).toBe(capture.read(1)?.queue);
  expect(capture.snapshot().pendingQueue).toBe(1);
  capture.record({ ...owned, outcome: "cancelled" });
  expect(capture.read(5)?.queue).toBe(capture.read(2)?.queue);
  expect(capture.snapshot().pendingQueue).toBe(0);
});

test("a settled trace yields its saturated budget without letting retired attempts replay", () => {
  const capture = createCapture(() => 0, 4);
  const emit = (traceKey: number, operationId: string) => {
    const tool = { traceKey, operationId, kind: "tool", origin: "desktop" } as const;
    capture.record({ ...tool, phase: "start" });
    capture.record({ ...tool, phase: "end", outcome: "success" });
  };
  capture.record({ traceKey: 1, kind: "submitted", origin: "desktop" });
  for (const id of ["a", "b", "c", "d"]) emit(1, id);
  capture.record({ traceKey: 1, kind: "terminal", origin: "desktop", outcome: "completed" });
  capture.record({ traceKey: 2, kind: "submitted", origin: "desktop" });
  emit(2, "a");
  emit(1, "a");
  emit(2, "a");
  const snapshot = capture.snapshot();
  expect(snapshot).toMatchObject({ traceEvictions: 1, openStages: 0, openTurns: 1 });
  expect(snapshot.metrics.find((row) => row.metric === "tool_success_rate")).toMatchObject({
    numerator: 5,
    denominator: 5,
  });
});

test("persists only explicit diagnostic consent across versions and revokes it on stop", async () => {
  const dir = await directory();
  const start = (appVersion: string) => {
    const service = createDiagnostics({ appVersion });
    service.initialize(dir);
    return service;
  };
  const first = start("0.0.9");
  expect(first.status().enabled).toBe(false);
  first.setEnabled(true);
  expect(await readdir(dir)).toEqual(["agent-diagnostics.enabled"]);
  const file = join(dir, "agent-diagnostics.enabled");
  expect(await readFile(file, "utf8")).toBe("true");
  const updated = start("0.0.10");
  expect(updated.readExecutionObserver()).toBeTypeOf("function");
  updated.setEnabled(false);
  expect(updated.readExecutionObserver()).toBeUndefined();
  expect(start("0.0.10").status().enabled).toBe(false);
  await writeFile(file, "true-not-valid");
  expect(start("0.0.10").status().enabled).toBe(false);
  const broken = createDiagnostics();
  broken.initialize(file);
  expect(() => broken.setEnabled(true)).toThrow();
  expect(broken.status().enabled).toBe(false);
});

test("tool lifecycle partitions starts across duplicate events, uncertainty and trace retirement", () => {
  const c = createCapture(() => 1, 64, 1);
  const facts = { origin: "desktop", traceKey: 1 } as const;
  c.record({ ...facts, kind: "submitted" });
  for (const [operationId, outcome] of [
    ["a", "completed"],
    ["b", "unknown"],
    ["c", undefined],
  ] as const) {
    const tool = { ...facts, kind: "tool", operationId } as const;
    for (let i = 0; i < 2; i++) c.record({ ...tool, phase: "start" });
    if (outcome) for (let i = 0; i < 2; i++) c.record({ ...tool, phase: "end", outcome });
  }
  const metric = () => c.snapshot().metrics.find((row) => row.metric === "tool_success_rate");
  expect(metric()).toMatchObject({
    started: 3,
    numerator: 1,
    denominator: 1,
    unknown: 1,
    pending: 1,
    notExecuted: 0,
  });
  c.record({ ...facts, kind: "submitted", traceKey: 2 });
  c.record({ ...facts, kind: "tool", operationId: "c", phase: "end", outcome: "completed" });
  expect(metric()).toMatchObject({ started: 3, denominator: 1, unknown: 2, pending: 0 });
  expect(c.snapshot()).toMatchObject({ traceEvictions: 1, unlinked: 1 });
});

test("a late conflict after default trace eviction withdraws the aggregate rate", () => {
  const capture = createCapture(() => 0);
  for (let traceKey = 1; traceKey <= 257; traceKey++) {
    const facts = { traceKey, origin: "desktop" } as const;
    capture.record({ ...facts, kind: "submitted" });
    capture.record({ ...facts, kind: "accepted" });
    capture.record({ ...facts, kind: "terminal", outcome: "completed" });
  }
  const rate = () => capture.snapshot().metrics.find((row) => row.metric === "turn_fault_rate");
  expect(rate()).toMatchObject({ available: true, denominator: 257 });
  capture.record({ origin: "desktop", traceKey: 1, kind: "terminal", outcome: "conflict" });
  expect(rate()).toMatchObject({ available: false, unlinkedTerminals: 1, denominator: 257 });
});

test("stream deltas bypass the observer and disabled child collection never reads identities", () => {
  const read = vi.fn(() => undefined);
  const ref = { threadId: "t", turnId: "a" };
  const facts = { conversation: ref, turnId: "a" };
  observeExecutionActivity(read, facts, {
    ...ref,
    type: "commandOutputDelta",
    itemId: "x",
    delta: "private",
  });
  expect(read).not.toHaveBeenCalled();
  observeExecutionActivity(read, facts, {
    ...ref,
    type: "childThreadsCreated",
    get childThreadIds(): string[] {
      throw Error("disabled");
    },
  });
  expect(read).toHaveBeenCalledOnce();
});

test("child bursts bound per-notice work and mark truncated evidence", () => {
  const capture = createCapture(() => 0);
  const read = () => capture.record;
  const facts = { conversation: { threadId: "t" }, turnId: "a" };
  emitExecutionObservation(read, facts, "submitted");
  observeExecutionActivity(read, facts, {
    type: "childThreadsCreated",
    threadId: "t",
    turnId: "a",
    childThreadIds: Array.from({ length: 100 }, (_, i) => `child-${i}`),
  });
  expect(capture.snapshot()).toMatchObject({ openStages: 32, correlationLoss: 1, upper: 34 });
  expect(capture.read(34)).toMatchObject({ kind: "child", incomplete: true });
});

test("fresh monotonic traces survive the retirement filter while old receipts stay retired", () => {
  const capture = createCapture(() => 0);
  const origin = "desktop" as const;
  for (let traceKey = 1; traceKey <= 5000; traceKey++) {
    const facts = { origin, traceKey };
    capture.record({ ...facts, kind: "submitted" });
    capture.record({ ...facts, kind: "accepted" });
    capture.record({ ...facts, kind: "terminal", outcome: "completed" });
  }
  expect(capture.snapshot()).toMatchObject({ unlinked: 0, traceEvictions: 4744, openTurns: 0 });
  capture.record({ origin, traceKey: 1120, kind: "submitted" });
  capture.record({ origin, traceKey: 1680, kind: "terminal", outcome: "completed" });
  const snapshot = capture.snapshot();
  expect(snapshot.unlinked).toBe(2);
  expect(snapshot.metrics.find((row) => row.metric === "logical_submissions")).toMatchObject({
    count: 5000,
    accepted: 5000,
  });
});

test("forced retirement of an open approval leaves a gap even after the parent completed", () => {
  const capture = createCapture(() => 1, 64, 1);
  const parent = { origin: "desktop", traceKey: 1 } as const;
  capture.record({ ...parent, kind: "submitted" });
  capture.record({ ...parent, kind: "approval", phase: "start", operationId: "pending" });
  capture.record({ ...parent, kind: "terminal", outcome: "completed" });
  capture.record({ ...parent, kind: "submitted", traceKey: 2 });
  expect(capture.snapshot()).toMatchObject({
    correlationLoss: 1,
    traceEvictions: 1,
    openStages: 0,
  });
  capture.record({ ...parent, kind: "terminal", traceKey: 2, outcome: "completed" });
  capture.record({ ...parent, kind: "submitted", traceKey: 3 });
  expect(capture.snapshot()).toMatchObject({ correlationLoss: 1, traceEvictions: 2 });
});
