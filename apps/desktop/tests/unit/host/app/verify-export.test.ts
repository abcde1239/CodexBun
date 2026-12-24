import {
  emitExecutionObservation,
  observeExecutionActivity,
} from "@host/orchestration/execution/observation.ts";
import { diagnosticVersion } from "@host/app/observability/diagnosticVersion.ts";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, expect, test } from "vite-plus/test";
import { createDiagnostics } from "@host/app/observability/diagnostics.ts";
import { editableTemplate, verifyExport } from "@host/app/observability/verifyExport.ts";
import { assessOfflineJsonl } from "@host/app/observability/offlineAssessment.ts";

const directories: string[] = [];
afterEach(async () => {
  for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true });
});

async function exportFixture({
  captureSize,
  includeDetails = true,
  overwriteDuringExport = false,
  empty = false,
}: {
  captureSize?: number;
  includeDetails?: boolean;
  overwriteDuringExport?: boolean;
  empty?: boolean;
} = {}) {
  const path = await mkdtemp(
    join(process.env.CODEXBUN_DIAGNOSTICS_TEST_OUTPUT ?? tmpdir(), "verify-export-"),
  );
  directories.push(path);
  const directory = join(path, "extracted");
  await mkdir(directory);
  let time = 0;
  let afterSnapshot: (() => void) | undefined;
  const diagnostics = createDiagnostics({
    now: () => ++time,
    captureSize,
    engineVersion: "codex-cli 0.179.0-beta.2+local",
    yieldTurn: () => {
      const callback = afterSnapshot;
      afterSnapshot = undefined;
      callback?.();
      return Promise.resolve();
    },
  });
  diagnostics.setEnabled(true);
  const record = diagnostics.readExecutionObserver()!;
  const desktop = { origin: "desktop", traceKey: 11 } as const;
  const mobile = { origin: "mobile", traceKey: 12 } as const;
  if (!empty) {
    record({ ...mobile, kind: "submitted" });
    record({
      origin: "desktop",
      kind: "queued",
      parentTraceKey: mobile.traceKey,
      operationId: "queue",
    });
    record({ ...desktop, kind: "submitted" });
    record({
      ...desktop,
      kind: "dispatched",
      parentTraceKey: mobile.traceKey,
      operationId: "queue",
    });
    record({ ...desktop, kind: "accepted" });
    record({
      ...desktop,
      kind: "tool",
      operation: "command",
      phase: "start",
      operationId: "PRIVATE_COMMAND",
    });
    record({
      ...desktop,
      kind: "tool",
      operation: "command",
      phase: "end",
      operationId: "PRIVATE_COMMAND",
      outcome: "completed",
    });
    record({
      ...desktop,
      kind: "tool",
      operation: "mcp",
      phase: "start",
      operationId: "different",
    });
    record({
      ...desktop,
      kind: "tool",
      operation: "mcp",
      phase: "end",
      operationId: "different",
      outcome: "failed",
    });
    record({
      ...desktop,
      kind: "tool",
      operation: "command",
      phase: "end",
      operationId: "not-started",
      outcome: "rejected",
    });
  }
  if (!empty && !captureSize) {
    record({ ...desktop, kind: "terminal", outcome: "completed" });
    record({ ...mobile, kind: "terminal", outcome: "rejected" });
  }
  if (overwriteDuringExport)
    afterSnapshot = () => {
      record({ ...desktop, kind: "terminal", outcome: "completed" });
    };
  const zip = join(path, "production.zip");
  expect(await diagnostics.export({}, zip, { includeDetails })).toEqual({ status: "exported" });
  const contents = unzipSync(await readFile(zip));
  for (const name of ["manifest.json", "metrics.jsonl", "spans.jsonl"])
    if (contents[name]) await writeFile(join(directory, name), contents[name]);
  diagnostics.setEnabled(false);
  return { directory, zip, contents };
}

type Row = {
  sequence?: number;
  kind?: string;
  origin?: string;
  trace?: string;
  item?: string;
  attempt?: string;
  metric?: string;
  numerator?: number;
  outcome?: string;
  outcomes?: Record<string, number | null>;
};
function rows(raw: Uint8Array): Row[] {
  return new TextDecoder()
    .decode(raw)
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Row);
}
const jsonl = (rows: Row[]) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

test("verifies a real export and creates only blank, trace-owned assessment templates", async () => {
  const { directory, contents } = await exportFixture();
  const spans = rows(contents["spans.jsonl"]);
  const mobile = spans.find((row) => row.kind === "submitted" && row.origin === "mobile")!;
  const desktop = spans.find((row) => row.kind === "submitted" && row.origin === "desktop")!;
  const attempts = spans.filter((span) => span.attempt).map((span) => span.attempt);
  const result = await verifyExport(directory);
  expect(result).toEqual({
    status: "complete",
    complete: true,
    toolSuccess: { numerator: 1, denominator: 2 },
    templates: [
      { task: mobile.trace, decisions: [], criteria: [], necessarySteps: [] },
      {
        task: desktop.trace,
        decisions: attempts.map((attempt, index) => ({
          attempt,
          receipt:
            index === 0
              ? { operation: "command", outcome: "completed" }
              : { operation: "mcp", outcome: "failed" },
          selection: { observed: "unknown" },
          target: { observed: "unknown" },
          parameters: { observed: "unknown" },
        })),
        criteria: [],
        necessarySteps: [],
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("PRIVATE_COMMAND");
});

test("receipts follow attempt IDs, never editable verdicts or ordering", async () => {
  const { directory } = await exportFixture();
  const verified = await verifyExport(directory);
  if (!verified.complete) throw new Error("Expected complete archive");
  const task = verified.templates[1];
  const evaluate = (decisions: unknown[]) =>
    assessOfflineJsonl(
      new TextEncoder().encode(JSON.stringify({ ...task, decisions })),
      verified.templates,
    );
  expect(() => evaluate(task.decisions)).toThrow(/Invalid/);
  const reversed = editableTemplate(task).decisions.reverse();
  const report = JSON.parse(evaluate(reversed).split("\n")[0]);
  expect(report.decisions.map((entry: { receipt: unknown }) => entry.receipt)).toEqual([
    { operation: "mcp", outcome: "failed" },
    { operation: "command", outcome: "completed" },
  ]);
  expect(report.toolAccuracy.value).toBeNull();
  expect(report.taskCompletion.status).toBe("not-evaluable");
});

test("partial production ring counts a retained pair, not the orphan end or aggregate metrics", async () => {
  const { directory, contents } = await exportFixture({ captureSize: 4 });
  const spans = rows(contents["spans.jsonl"]);
  expect(spans[0]).toMatchObject({ sequence: 7, attempt: expect.any(String) });
  const metrics = rows(contents["metrics.jsonl"]);
  expect(metrics.find((row) => row.metric === "tool_success_rate")).toMatchObject({
    numerator: 1,
    denominator: 2,
  });
  metrics.find((row) => row.metric === "tool_success_rate")!.numerator = 50;
  await writeFile(join(directory, "metrics.jsonl"), jsonl(metrics));
  expect(await verifyExport(directory)).toEqual({
    status: "incomplete",
    complete: false,
    reason: "window-loss",
    toolSuccess: { numerator: 0, denominator: 1 },
  });
});

test("aggregate-only is incomplete; a zip or unparseable input returns only a fixed reason", async () => {
  const { directory, zip } = await exportFixture({ includeDetails: false });
  expect(await verifyExport(directory)).toEqual({
    status: "incomplete",
    complete: false,
    reason: "no-details",
    toolSuccess: { numerator: 0, denominator: 0 },
  });
  expect(await verifyExport(zip)).toMatchObject({ status: "invalid", reason: "invalid-input" });
  await writeFile(join(directory, "manifest.json"), "PRIVATE_DIAGNOSTIC_PAYLOAD");
  expect(await verifyExport(directory)).toEqual({
    status: "invalid",
    complete: false,
    reason: "invalid-format",
    toolSuccess: { numerator: 0, denominator: 0 },
  });
});

test.each(["replayed", "ownership-conflict", "metric-mismatch", "unsupported-format"] as const)(
  "rejects modified evidence: %s",
  async (reason) => {
    const { directory, contents } = await exportFixture();
    if (reason === "metric-mismatch") {
      const metrics = rows(contents["metrics.jsonl"]);
      metrics.find((row) => row.metric === "tool_success_rate")!.numerator = 2;
      await writeFile(join(directory, "metrics.jsonl"), jsonl(metrics));
    } else if (reason === "unsupported-format") {
      const manifest = new TextDecoder().decode(contents["manifest.json"]);
      await writeFile(
        join(directory, "manifest.json"),
        manifest.replace("matched-item-and-known-result", "unverified"),
      );
    } else {
      const spans = rows(contents["spans.jsonl"]);
      const end = spans.find((row) => row.attempt)!;
      if (reason === "replayed") end.sequence = end.sequence! - 1;
      else {
        end.trace = spans[0].trace;
        end.origin = spans[0].origin;
      }
      await writeFile(join(directory, "spans.jsonl"), jsonl(spans));
    }
    expect(await verifyExport(directory)).toEqual({
      status: "invalid",
      complete: false,
      reason,
      toolSuccess: { numerator: 0, denominator: 0 },
    });
  },
);

test("rejects an attempt UUID reused by a different item even with unique sequences", async () => {
  const { directory, contents } = await exportFixture();
  const spans = rows(contents["spans.jsonl"]);
  const [first, second] = spans.filter((row) => row.attempt);
  second.attempt = first.attempt;
  await writeFile(join(directory, "spans.jsonl"), jsonl(spans));
  expect(await verifyExport(directory)).toMatchObject({
    complete: false,
    status: "invalid",
    reason: "ownership-conflict",
  });
});

test("honors explicit missing slots produced by the exporter while retaining an intact pair", async () => {
  const { directory, contents } = await exportFixture({
    captureSize: 10,
    overwriteDuringExport: true,
  });
  expect(rows(contents["spans.jsonl"])[0]).toEqual({ sequence: 1, missing: true });
  expect(await verifyExport(directory)).toEqual({
    status: "incomplete",
    complete: false,
    reason: "window-loss",
    toolSuccess: { numerator: 1, denominator: 2 },
  });
});

test("an unconfirmed unknown tool end cannot stand in for explicit non-execution", async () => {
  const { directory, contents } = await exportFixture();
  const spans = rows(contents["spans.jsonl"]);
  spans.find((row) => row.outcome === "rejected")!.outcome = "unknown";
  await writeFile(join(directory, "spans.jsonl"), jsonl(spans));
  expect(await verifyExport(directory)).toMatchObject({
    status: "invalid",
    reason: "invalid-evidence",
  });
});

test.each(["turn_fault_rate", "unstarted_tool_outcomes"])(
  "%s requires its full shape and matching counters in a complete window",
  async (metric) => {
    const { directory, contents } = await exportFixture();
    const path = join(directory, "metrics.jsonl");
    const metrics = rows(contents["metrics.jsonl"]);
    const index = metrics.findIndex((row) => row.metric === metric);
    const original = metrics[index];
    metrics[index] = { metric };
    await writeFile(path, jsonl(metrics));
    expect(await verifyExport(directory)).toMatchObject({
      status: "invalid",
      reason: "invalid-format",
    });
    metrics[index] = original;
    if (metric === "turn_fault_rate") original.numerator = 1;
    else original.outcomes!.rejected = 0;
    await writeFile(path, jsonl(metrics));
    expect(await verifyExport(directory)).toMatchObject({
      status: "invalid",
      reason: "metric-mismatch",
    });
  },
);

test("an empty detailed export is complete with zero attempts and no templates", async () => {
  const { directory } = await exportFixture({ empty: true });
  expect(await verifyExport(directory)).toEqual({
    status: "complete",
    complete: true,
    toolSuccess: { numerator: 0, denominator: 0 },
    templates: [],
  });
});

async function exportLongTrace(scenario: "closed" | "open" | "overflow" | "gap") {
  const path = await mkdtemp(
    join(process.env.CODEXBUN_DIAGNOSTICS_TEST_OUTPUT ?? tmpdir(), "long-export-"),
  );
  directories.push(path);
  const directory = join(path, "extracted");
  await mkdir(directory);
  let time = 0;
  const diagnostics = createDiagnostics({
    now: () => time,
    captureSize: scenario === "overflow" ? 24 : undefined,
  });
  diagnostics.setEnabled(true);
  const record = diagnostics.readExecutionObserver()!;
  const trace = { traceKey: 1, origin: "desktop" } as const;
  record({ ...trace, kind: "submitted" });
  record({ ...trace, kind: "accepted" });
  if (scenario === "overflow") {
    // Fill the process budget with active IDs. Replayed, untrackable events
    // must not flush the retained evidence or prevent tracked ends matching.
    for (let i = 0; i < 24; i++)
      record({ ...trace, kind: "tool", phase: "start", operationId: `tool-${i}` });
    for (let i = 0; i < 100; i++) {
      record({ ...trace, kind: "tool", phase: "start", operationId: "overflow" });
      record({ ...trace, kind: "tool", phase: "end", operationId: "overflow", outcome: "success" });
    }
    record({ ...trace, kind: "tool", phase: "end", operationId: "tool-23", outcome: "failed" });
  } else if (scenario === "gap") {
    record({ ...trace, kind: "wait", operationId: "native", phase: "end" });
  } else {
    for (let i = 0; i < 1200; i++) {
      const tool = {
        ...trace,
        kind: "tool",
        operation: "command",
        operationId: `tool-${i}`,
      } as const;
      record({ ...tool, phase: "start" });
      record({ ...tool, phase: "start" });
      time++;
      const end = { ...tool, phase: "end", outcome: i % 4 ? "completed" : "failed" } as const;
      record(end);
      record(end);
    }
    const wait = (i: number) =>
      ({
        ...trace,
        kind: i % 2 === 0 ? "approval" : "question",
        operationId: `tool-${i}`, // Different kind, same transient ID.
      }) as const;
    for (let i = 0; i < 25; i++) {
      record({ ...wait(i), phase: "start" });
      time++;
    }
    for (let i = 0; i < 25; i++) {
      record({ ...wait(i), phase: "end", outcome: "success" });
      time++;
    }
    record({ ...wait(0), phase: "start" });
    record({ ...wait(0), phase: "end", outcome: "success" });
    for (const kind of ["wait", "compaction"] as const) {
      record({ ...trace, kind, phase: "start", operationId: "same" });
      time += 3;
      record({ ...trace, kind, phase: "end", operationId: "same" });
    }
  }
  if (scenario !== "open") record({ ...trace, kind: "terminal", outcome: "completed" });
  const zip = join(path, "trace.zip");
  expect(await diagnostics.export({}, zip, { includeDetails: true })).toEqual({
    status: "exported",
  });
  diagnostics.setEnabled(false);
  const contents = unzipSync(await readFile(zip));
  for (const [name, bytes] of Object.entries(contents))
    await writeFile(join(directory, name), bytes);
  return { directory, contents, metrics: rows(contents["metrics.jsonl"]) };
}

test("long attempts, overlapping user waits and replayed stages reconcile and fit a bound assessment", async () => {
  const { directory, contents, metrics } = await exportLongTrace("closed");
  expect(metrics.find((row) => row.metric === "tool_success_rate")).toMatchObject({
    numerator: 900,
    denominator: 1200,
  });
  expect(metrics.find((row) => row.metric === "user_wait_union_ms")).toMatchObject({
    count: 1,
    sumMs: 49,
  });
  expect(metrics.find((row) => row.metric === "context_compaction_ms")).toMatchObject({
    count: 1,
    sumMs: 3,
  });
  expect(metrics.find((row) => row.metric === "approvals")).toMatchObject({
    outcomes: { success: 13 },
  });
  expect(new TextDecoder().decode(contents["spans.jsonl"])).not.toContain("tool-0");
  const verified = await verifyExport(directory);
  expect(verified).toMatchObject({
    complete: true,
    toolSuccess: { numerator: 900, denominator: 1200 },
  });
  if (!verified.complete) throw new Error("Expected a verified export");
  const [template] = verified.templates;
  expect(template.decisions).toHaveLength(1200);
  const encoded = new TextEncoder().encode(JSON.stringify(editableTemplate(template)));
  expect(encoded.byteLength).toBeGreaterThan(128 * 1024);
  const [task, batch] = assessOfflineJsonl(encoded, verified.templates)
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(task.toolAccuracy).toMatchObject({ denominator: 0, coverage: 0 });
  expect(batch.submissionCoverage).toEqual({ assessed: 1, submitted: 1, value: 1 });

  // A complete export's published wait distribution must match anonymous stage pairs.
  await writeFile(
    join(directory, "metrics.jsonl"),
    jsonl(
      metrics.map((row) => (row.metric === "user_wait_union_ms" ? { ...row, sumMs: 50 } : row)),
    ),
  );
  expect(await verifyExport(directory)).toMatchObject({
    status: "invalid",
    reason: "metric-mismatch",
  });
});

test.each(["open", "gap", "overflow"] as const)(
  "%s traces export usable evidence but cannot drive assessment",
  async (scenario) => {
    const { directory, contents, metrics } = await exportLongTrace(scenario);
    const manifest = JSON.parse(new TextDecoder().decode(contents["manifest.json"]));
    expect(manifest.detailWindow.completeForAggregateWindow).toBe(false);
    if (scenario === "open") expect(manifest.loss.openTurns).toBe(1);
    if (scenario === "overflow") {
      expect(manifest.loss).toMatchObject({ correlation: 200, openStages: 23 });
      expect(manifest.aggregateWindow.lastSequence).toBe(28);
      expect(metrics.find((row) => row.metric === "tool_success_rate")).toMatchObject({
        numerator: 0,
        denominator: 1,
      });
    }
    expect(await verifyExport(directory)).toEqual({
      status: "incomplete",
      complete: false,
      reason: "window-loss",
      toolSuccess:
        scenario === "open"
          ? { numerator: 900, denominator: 1200 }
          : { numerator: 0, denominator: scenario === "overflow" ? 1 : 0 },
    });
  },
);

test.each([3, 4])("reads v%i using its original evidence rules", async (version) => {
  const { contents, directory } = await exportFixture();
  const manifest = JSON.parse(new TextDecoder().decode(contents["manifest.json"]));
  manifest.ruleVersion = version;
  manifest.capabilities.executionKinds = manifest.capabilities.executionKinds.filter(
    (kind: string) => kind !== "connection" && kind !== "child",
  );
  if (version === 3) delete manifest.loss.openTurns;
  const metrics = rows(contents["metrics.jsonl"]);
  const events = metrics.find((row) => row.metric === "events")!;
  const turn = metrics.find((row) => row.metric === "turn_fault_rate")!;
  Reflect.deleteProperty(turn, "available");
  Reflect.deleteProperty(turn, "unlinkedTerminals");
  const counts = Reflect.get(events, "counts");
  Reflect.deleteProperty(counts, "child");
  Reflect.deleteProperty(counts, "connection");
  const tool = metrics.find((row) => row.metric === "tool_success_rate")!;
  for (const key of ["unknown", "pending", "notExecuted"]) Reflect.deleteProperty(tool, key);
  await writeFile(join(directory, "metrics.jsonl"), jsonl(metrics));
  await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
  if (version === 4) {
    expect(await verifyExport(directory)).toMatchObject({ status: "complete" });
    return;
  }
  expect(await verifyExport(directory)).toEqual({
    status: "incomplete",
    complete: false,
    reason: "legacy-rules",
    toolSuccess: { numerator: 1, denominator: 2 },
  });
});

test("the manifest cannot declare an open long turn complete just by clearing its loss flag", async () => {
  const { contents, directory } = await exportLongTrace("open");
  const manifest = JSON.parse(new TextDecoder().decode(contents["manifest.json"]));
  manifest.loss.openTurns = 0;
  manifest.detailWindow.completeForAggregateWindow = true;
  await writeFile(join(directory, "manifest.json"), JSON.stringify(manifest));
  expect(await verifyExport(directory)).toMatchObject({
    status: "invalid",
    reason: "invalid-evidence",
  });
});

test("diagnostics retain the release channel but discard arbitrary local metadata", () => {
  expect(diagnosticVersion("codex-cli 0.179.0-beta.2+local")).toBe("0.179.0-beta.2");
  expect(diagnosticVersion("v1.2.3-rc1")).toBe("1.2.3-rc1");
  expect(diagnosticVersion("1.2.3-user-name")).toBeUndefined();
});

test("connection notices and child receipts round-trip without synthetic waits or tool calls", async () => {
  const { directory } = await exportFixture({ empty: true });
  const d = createDiagnostics();
  d.setEnabled(true);
  const read = d.readExecutionObserver;
  const facts = { conversation: { threadId: "t" }, turnId: "a" };
  emitExecutionObservation(read, facts, "submitted");
  emitExecutionObservation(read, facts, "accepted");
  for (let i = 0; i < 2; i++)
    observeExecutionActivity(read, facts, {
      type: "connection",
      threadId: "t",
      turnId: "a",
      connection: { label: "PRIVATE", detail: "PRIVATE" },
    });
  observeExecutionActivity(read, facts, {
    type: "childThreadsCreated",
    threadId: "t",
    turnId: "a",
    childThreadIds: ["PRIVATE_CHILD", "PRIVATE_CHILD", "private_child"],
  });
  const done = {
    type: "subAgentCompleted",
    threadId: "t",
    turnId: "a",
    childThreadId: "private_child",
    itemId: "private",
  } as const;
  observeExecutionActivity(read, facts, { ...done, turnId: "other" });
  observeExecutionActivity(read, facts, { ...done, childThreadId: "PRIVATE_CHILD" });
  observeExecutionActivity(read, facts, done);
  emitExecutionObservation(read, facts, "terminal", 10, "completed");
  const zip = join(directory, "retry.zip");
  expect(await d.export({}, zip, { includeDetails: true })).toEqual({ status: "exported" });
  const contents = unzipSync(await readFile(zip));
  for (const name of ["manifest.json", "metrics.jsonl", "spans.jsonl"])
    await writeFile(join(directory, name), contents[name]);
  const notices = rows(contents["spans.jsonl"]).filter((row) => row.kind === "connection");
  expect(notices).toHaveLength(2);
  for (const notice of notices) {
    expect(notice).not.toHaveProperty("phase");
    expect(notice).not.toHaveProperty("durationMs");
  }
  const children = rows(contents["spans.jsonl"]).filter((row) => row.kind === "child");
  expect(children).toHaveLength(4);
  expect(children[1].item).not.toBe(children[0].item);
  expect(children[3].item).toBe(children[1].item);
  expect(children[0]).toMatchObject({
    phase: "start",
    trace: notices[0].trace,
    item: expect.any(String),
  });
  expect(children[2]).toMatchObject({
    phase: "end",
    trace: notices[0].trace,
    item: children[0].item,
  });
  expect(new TextDecoder().decode(contents["spans.jsonl"])).not.toMatch(/private/i);
  const verified = await verifyExport(directory);
  if (!verified.complete) throw new Error("Expected verified child receipt");
  const template = editableTemplate(verified.templates[0]);
  expect(template.childReview?.children).toEqual(
    children.slice(0, 2).map(({ item }) => ({ child: item, reviewed: false })),
  );
  expect(
    assessOfflineJsonl(new TextEncoder().encode(JSON.stringify(template)), verified.templates),
  ).toContain('"reviewed":0');
  expect(verified).toMatchObject({
    status: "complete",
    toolSuccess: { numerator: 0, denominator: 0 },
  });
});

test("a fabricated pending start cannot pass as a complete export even with balanced totals", async () => {
  const { directory, contents } = await exportFixture();
  const metrics = rows(contents["metrics.jsonl"]);
  const tool = metrics.find((row) => row.metric === "tool_success_rate")!;
  Object.assign(tool, { started: 3, pending: 1 });
  await writeFile(join(directory, "metrics.jsonl"), jsonl(metrics));
  expect(await verifyExport(directory)).toMatchObject({ status: "invalid" });
});
