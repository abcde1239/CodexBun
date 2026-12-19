import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { isProgress } from "@codexbun/mobile-protocol/chats";
import { MobileTranscript } from "@host/app/mobile/transcript.ts";
import { timelinePage } from "@host/app/mobile/historyTimeline.ts";
import { readCommandEvent } from "@host/codex/events/commandExecution.ts";
import { readFileChangeEvent } from "@host/codex/events/fileChange.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import { createProjectChecks } from "@host/workspace/checks/checkEvidence.ts";
import { projectCheckDefinitionFile } from "@host/workspace/checks/projectDefinitions.ts";
import type { CommandExecutionStatus } from "@shared/conversation/conversation.ts";
import { reconcileItem, type ChatItem } from "@shared/conversation/timelineItems.ts";

const fsFaults = vi.hoisted(() => ({ close: false }));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return {
    ...actual,
    closeSync(fd: number) {
      actual.closeSync(fd);
      if (fsFaults.close) throw new Error("configuration close failed");
    },
  };
});

const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  fsFaults.close = false;
  for (const dir of temporary.splice(0)) rmSync(dir, { force: true, recursive: true });
});
const scope = ["src/feature.ts"];
const entry = {
  id: "probe",
  label: "Feature check",
  command: "workspace-probe --feature",
  scope,
  report: "stdout-v1",
};
const report = JSON.stringify({
  schema: "codexbun-check/v1",
  check: "probe",
  scope,
  finishedAtMs: 150,
  counts: { passed: 3, failed: 0, skipped: 1 },
});

function scenario() {
  const workspace = normalize(mkdtempSync(join(tmpdir(), "codexbun-check-")));
  temporary.push(workspace);
  const thread = randomUUID();
  const checks = createProjectChecks();
  const { observe } = checks.openLive(workspace, undefined, new AbortController().signal);
  const history = (id: string, raw: unknown, context: { workspace: string }) =>
    checks.history(context.workspace, id, readHistory(id, raw, context));
  const define = (entries: unknown[] = [entry]) =>
    writeFileSync(
      join(workspace, projectCheckDefinitionFile),
      JSON.stringify({ version: 1, checks: entries }),
    );
  const item = (
    id: string,
    status: CommandExecutionStatus,
    code: number | null,
    output: string | null = null,
    cwd = workspace,
    command = entry.command,
  ) => ({
    type: "commandExecution",
    id,
    status,
    cwd,
    command,
    exitCode: code,
    aggregatedOutput: output,
    startedAtMs: 100,
    ...(status !== "inProgress" && { completedAtMs: 200 }),
  });
  const emit = (
    turn: string,
    raw: Omit<ReturnType<typeof item>, "startedAtMs"> & { startedAtMs?: number },
    method = raw.status === "inProgress" ? "item/started" : "item/completed",
  ) => {
    const event = readCommandEvent(method, { item: raw }, thread, turn, workspace);
    if (!event || event.type === "commandOutputDelta")
      throw new Error("Expected projected command");
    observe({ type: "turn", threadId: thread, turnId: turn });
    const projected = observe(event);
    if (projected.type !== "commandStarted" && projected.type !== "commandCompleted")
      throw new Error("Expected projected command");
    return projected;
  };
  const restore = (turn: string, ...items: object[]) => ({ id: turn, status: "completed", items });
  return { workspace, thread, define, item, emit, restore, history, checks };
}

test("only exact explicitly defined live commands bind; existing history and mismatched worktrees do not acquire checks", () => {
  const { workspace, thread, define, item, emit, restore, history: readProjected } = scenario();
  expect(emit("ordinary", item("a", "inProgress", null))).not.toHaveProperty("check");
  define();
  const now = performance.now();
  const clock = vi.spyOn(performance, "now").mockReturnValue(now);
  expect(emit("ordinary", item("a", "completed", 0, report))).not.toHaveProperty("check");
  const history = readProjected(
    thread,
    [restore("old", item("a", "completed", 0, "ordinary output"))],
    {
      workspace,
    },
  );
  expect(history[0].events[0]).not.toHaveProperty("check");
  clock.mockReturnValue(now + 15_001);
  const sibling = join(workspace, "worktree");
  mkdirSync(sibling);
  expect(emit("other", item("a", "inProgress", null, null, sibling))).not.toHaveProperty("check");
  expect(
    emit("other", item("b", "inProgress", null, null, workspace, `${entry.command} && echo ok`)),
  ).not.toHaveProperty("check");
  define([entry, { ...entry, id: "ambiguous" }]);
  clock.mockReturnValue(now + 30_002);
  expect(emit("ambiguous", item("a", "inProgress", null))).not.toHaveProperty("check");
});

test("keeps failed and rerun results separate, counts bound to final output and explicit scope", () => {
  const { workspace, thread, define, item, emit, restore, history: readProjected } = scenario();
  define();
  const fail = item("f", "failed", 1, report.replace('"failed":0', '"failed":2'));
  emit("first", item("f", "inProgress", null));
  expect(emit("first", fail).check).toMatchObject({
    outcome: "failed",
    counts: { failed: 2 },
    scope,
  });
  const rerun = item("p", "completed", 0, report);
  emit("retry", item("p", "inProgress", null));
  expect(emit("retry", rerun).check).toMatchObject({
    outcome: "passed",
    counts: { passed: 3 },
    scope,
  });
  const [first, retry] = readProjected(thread, [restore("first", fail), restore("retry", rerun)], {
    workspace,
  });
  expect(first.events[0]).toMatchObject({
    check: { threadId: thread, turnId: "first", itemId: "f", outcome: "failed" },
  });
  expect(retry.events[0]).toMatchObject({
    check: { threadId: thread, turnId: "retry", itemId: "p", outcome: "passed" },
  });
  const conflict = readProjected(
    thread,
    [restore("first", { ...fail, status: "completed", exitCode: 0 })],
    { workspace },
  );
  expect(conflict[0].events[0]).not.toHaveProperty("check");
  for (const [index, output] of [
    "3 tests passed",
    `log\n${report}`,
    report.replace("src/feature.ts", "src/other.ts"),
    report.replace('"check":"probe"', '"check":"unrelated"'),
    report.replace('"failed":0', '"failed":42'),
    report.replace('"finishedAtMs":150', '"finishedAtMs":99'),
  ].entries()) {
    const id = `bad-report-${index}`;
    emit("third", item(id, "inProgress", null));
    const { check } = emit("third", item(id, "completed", 0, output));
    expect(check).toMatchObject({
      outcome: index === 4 ? "unknown" : "passed",
      freshness: "unknown",
    });
    expect(check).not.toHaveProperty("counts");
  }
  const { startedAtMs: _, ...withoutStart } = item("wire-no-time", "inProgress", null);
  emit("live-bounds", withoutStart);
  const {
    startedAtMs: _start,
    completedAtMs: _end,
    ...withoutTimes
  } = item(
    "wire-no-time",
    "completed",
    0,
    report.replace('"finishedAtMs":150', `"finishedAtMs":${Date.now()}`),
  );
  expect(emit("live-bounds", withoutTimes).check).toMatchObject({
    outcome: "passed",
    counts: { passed: 3 },
  });
});

test.each([0, 3])(
  "stdout-v1 with no passed cases and %i skipped keeps exit 0 but not a passing check, live and cold",
  (skipped) => {
    const { workspace, thread, define, item, emit, restore } = scenario();
    define();
    const output = JSON.stringify({
      ...JSON.parse(report),
      counts: { passed: 0, failed: 0, skipped },
    });
    const raw = item("empty", "completed", 0, output);
    emit("turn", item("empty", "inProgress", null));
    const live = emit("turn", raw);
    const turns = readHistory(thread, [restore("turn", raw)], { workspace });
    const [cold] = createProjectChecks().history(workspace, thread, turns);
    for (const event of [live, cold.events[0]]) {
      expect(event).toMatchObject({
        type: "commandCompleted",
        status: "completed",
        exitCode: 0,
        check: { outcome: "unknown" },
      });
      expect(event).not.toHaveProperty("check.counts");
    }
  },
);

test.each([
  { started: undefined, finalStart: undefined, finalEnd: 150, reportAt: 175, counts: false },
  { started: undefined, finalStart: undefined, finalEnd: 150, reportAt: 150, counts: true },
  { started: undefined, finalStart: 125, finalEnd: undefined, reportAt: 110, counts: false },
  { started: 80, finalStart: undefined, finalEnd: 150, reportAt: 90, counts: true },
])(
  "live report at $reportAt preserves partial wire timing ($started/$finalStart/$finalEnd)",
  ({ started, finalStart, finalEnd, reportAt, counts }) => {
    const { define, item, emit } = scenario();
    define();
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    emit("timing", { ...item("a", "inProgress", null), startedAtMs: started });
    clock.mockReturnValue(200);
    const done = emit("timing", {
      ...item(
        "a",
        "completed",
        0,
        report.replace('"finishedAtMs":150', `"finishedAtMs":${reportAt}`),
      ),
      startedAtMs: finalStart,
      completedAtMs: finalEnd,
    });
    expect(done).toMatchObject({ status: "completed", exitCode: 0, check: { outcome: "passed" } });
    if (counts) expect(done.check?.counts).toEqual({ passed: 3, failed: 0, skipped: 1 });
    else expect(done.check).not.toHaveProperty("counts");
  },
);

test("only confirmed absolute, same-turn changes mark a live check and duplicate patches cannot mark a later rerun", () => {
  const { workspace, thread, define, item, emit } = scenario();
  define();
  const write = (id: string, path: string, status: string) =>
    readFileChangeEvent(
      "item/completed",
      {
        item: {
          type: "fileChange",
          id,
          status,
          changes: [{ path, diff: "+text", kind: { type: "add" } }],
        },
      },
      thread,
      "check",
    )!;
  const early = write("early", join(workspace, scope[0]), "completed");
  let items = reconcileItem([], early);
  items = reconcileItem(items, emit("check", item("first", "completed", 0, report)));
  for (const event of [
    early,
    write("elsewhere", join(workspace, "sibling", scope[0]), "completed"),
    write("failed", join(workspace, scope[0]), "failed"),
    write("unbound", scope[0], "completed"),
  ]) {
    items = reconcileItem(items, event);
    expect(items.find((row) => row.itemId === event.itemId)).not.toHaveProperty("checksChanged");
  }
  const later = write("later", join(workspace, scope[0]), "completed");
  items = reconcileItem(items, later);
  items = reconcileItem(items, emit("check", item("rerun", "completed", 0, report)));
  items = reconcileItem(items, later);
  expect(items.find((row) => row.itemId === "later")).toMatchObject({
    checksChanged: [{ threadId: thread, turnId: "check", itemId: "first" }],
  });
});

test("desktop reconciliation and live/mobile history project original opaque anchors without engine IDs", () => {
  const { workspace, thread, define, item, emit, restore, history: readProjected } = scenario();
  define();
  const started = emit("check", item("a", "inProgress", null));
  const done = item("a", "completed", 0, report);
  const completed = emit("check", done);
  const transcript = new MobileTranscript(thread, "check");
  let desktop: ChatItem[] = [];
  for (const event of [started, completed]) {
    desktop = reconcileItem(desktop, event);
    expect(transcript.observe(event)).toBe(true);
  }
  expect(desktop).toMatchObject([
    { kind: "command", itemId: "a", check: { turnId: "check", outcome: "passed" } },
  ]);
  const timeline = transcript.lines("stream");
  expect(isProgress({ status: "completed", reply: "", timeline, commands: timeline })).toBe(true);
  const [live] = timeline;
  const saved = timelinePage(readProjected(thread, [restore("check", done)], { workspace }))
    .lines[0];
  expect(saved).toEqual(live);
  if (live.role !== "command") throw new Error("Expected command row");
  expect(live.check).toEqual({
    id: "probe",
    rowId: live.id,
    label: entry.label,
    scope,
    freshness: "unknown",
    outcome: "passed",
    counts: { passed: 3, failed: 0, skipped: 1 },
  });
  expect(
    isProgress({ status: "completed", reply: "", timeline: [{ ...live, id: "another-item" }] }),
  ).toBe(false);
});

test("does not confuse declined, cancelled, not started and unknown with failure", () => {
  const { thread, define, item, emit } = scenario();
  define();
  const declined = emit("rejected", item("a", "declined", null, report));
  expect(declined.check).toMatchObject({ outcome: "declined" });
  expect(declined.check).not.toHaveProperty("counts");
  const denied =
    "Failed to create unified exec process: app runtime provisioning service is unavailable; refusing helper fallback";
  const transcript = new MobileTranscript(thread, "check");
  transcript.observe(emit("check", item("a", "inProgress", null)));
  expect(transcript.lines("stream", false, undefined, true)[0]).toMatchObject({
    check: { outcome: "cancelled" },
  });
  expect(transcript.lines("stream")[0]).toMatchObject({ check: { outcome: "unknown" } });
  expect(emit("check", item("a", "failed", -1, denied)).check?.outcome).toBe("notRun");
  emit("check", item("b", "inProgress", null));
  expect(emit("check", item("b", "completed", null, report)).check?.outcome).toBe("unknown");
});

test("identical IDs in another client or worktree do not borrow outcomes or reports", () => {
  const first = scenario();
  const second = scenario();
  first.define();
  second.define([{ ...entry, label: "Second project check" }]);
  const turn = "same-turn";
  const raw = first.item("same-command", "completed", 0, report);
  expect(first.emit(turn, raw)).toMatchObject({
    check: { label: entry.label, outcome: "passed", counts: { passed: 3 } },
  });
  const unproven = { ...raw, status: "failed", exitCode: 1, aggregatedOutput: "ordinary output" };
  const independent = createProjectChecks();
  const [isolated] = independent.history(
    first.workspace,
    first.thread,
    readHistory(first.thread, [first.restore(turn, unproven)]),
  );
  expect(isolated.events[0]).not.toHaveProperty("check");
  const [mismatch] = first.history(first.thread, [first.restore(turn, unproven)], {
    workspace: first.workspace,
  });
  expect(mismatch.events[0]).not.toHaveProperty("check");
  const [crossProject] = first.history(
    first.thread,
    [first.restore(turn, { ...raw, cwd: second.workspace, aggregatedOutput: "ordinary output" })],
    { workspace: second.workspace },
  );
  expect(crossProject.events[0]).not.toHaveProperty("check");
  expect(second.emit(turn, second.item("same-command", "failed", 1))).toMatchObject({
    check: { label: "Second project check", outcome: "failed" },
  });
});

test("negative configuration is cached; ordinary history does not populate or refresh the config cache", () => {
  const { workspace, item, define, emit } = scenario();
  const now = performance.now();
  const clock = vi.spyOn(performance, "now").mockReturnValue(now);
  const historyOnly = scenario();
  const old = historyOnly.history(
    historyOnly.thread,
    [historyOnly.restore("old", historyOnly.item("a", "completed", 0, "ordinary output"))],
    { workspace: historyOnly.workspace },
  );
  expect(old[0].events[0]).not.toHaveProperty("check");
  historyOnly.define();
  expect(historyOnly.emit("configured", historyOnly.item("b", "inProgress", null))).toHaveProperty(
    "check",
  );
  expect(emit("unconfigured", item("a", "inProgress", null))).not.toHaveProperty("check");
  define();
  expect(emit("still-unconfigured", item("b", "inProgress", null))).not.toHaveProperty("check");
  clock.mockReturnValue(now + 15_001);
  expect(emit("configured", item("c", "inProgress", null))).toHaveProperty("check");
  rmSync(join(workspace, projectCheckDefinitionFile));
  expect(emit("cached", item("d", "inProgress", null))).toHaveProperty("check");
  clock.mockReturnValue(now + 30_002);
  expect(emit("unconfigured-again", item("e", "inProgress", null))).not.toHaveProperty("check");
});

test("a close failure fails closed and does not interrupt the ordinary command event", () => {
  const { define, item, emit } = scenario();
  define();
  fsFaults.close = true;
  expect(emit("ordinary", item("a", "inProgress", null))).toMatchObject({
    type: "commandStarted",
    status: "inProgress",
  });
  fsFaults.close = false;
  expect(emit("ordinary", item("b", "inProgress", null))).not.toHaveProperty("check");
});

test("detached history recognizes only a self-contained timed reporter and marks scoped edits in later loaded turns", () => {
  const { workspace, thread, define, item, emit, restore, history: readProjected } = scenario();
  define();
  emit("warm-cache", item("ordinary-start", "inProgress", null));
  const sameItemDifferentTurn = {
    ...item("a", "completed", 0, report),
    startedAtMs: 300,
    completedAtMs: 400,
  };
  const [check, later, stale] = readProjected(
    thread,
    [
      restore("verified", item("a", "completed", 0, report)),
      restore("edited", {
        type: "fileChange",
        id: "change",
        status: "completed",
        changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
      }),
      restore("different-execution", sameItemDifferentTurn),
    ],
    { workspace },
  );
  expect(check.events[0]).toMatchObject({
    check: { freshness: "changedAfter", outcome: "passed", counts: { passed: 3 } },
  });
  expect(later.events[0]).toMatchObject({
    checksChanged: [{ threadId: thread, turnId: "verified", itemId: "a" }],
  });
  expect(stale.events[0]).not.toHaveProperty("check");
  expect(timelinePage([check, later, stale]).lines[0]).toMatchObject({
    role: "command",
    check: { freshness: "changedAfter" },
  });
});

test.each(["foreign outer turn", "mismatched patch turn", "foreign patch thread"])(
  "history ignores a patch with %s while projecting valid evidence",
  (mismatch) => {
    const { workspace, thread, define, item, emit, restore, checks } = scenario();
    define();
    const run = item("check", "completed", 0);
    emit("checked", run);
    const [original, patch] = readHistory(thread, [
      restore("checked", run),
      restore("edited", {
        type: "fileChange",
        id: "change",
        status: "completed",
        changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
      }),
    ]);
    if (mismatch === "foreign outer turn") patch.threadId = "other-thread";
    else {
      const event = patch.events[0];
      if (event.type !== "fileChange") throw new Error("Expected patch");
      if (mismatch === "mismatched patch turn") event.turnId = "other-turn";
      else event.threadId = "other-thread";
    }
    const input = [original, patch];
    const snapshot = structuredClone(input);
    const projected = checks.history(workspace, thread, input);
    expect(projected[0].events[0]).toMatchObject({ check: { freshness: "unknown" } });
    expect(projected[1]).toBe(patch);
    expect(input).toEqual(snapshot);
    expect(checks.history(workspace, thread, [original])[0].events[0]).toMatchObject({
      check: { freshness: "unknown" },
    });
  },
);

test.each(["unknown", "changedAfter"] as const)(
  "pre-annotated history (%s) cannot mutate inputs or poison the retained run with the same IDs",
  (freshness) => {
    const { workspace, thread, define, item, emit, restore, checks } = scenario();
    define();
    const run = item("check", "completed", 0);
    const observed = emit("checked", run);
    const [retained] = readHistory(thread, [restore("checked", run)]);
    const [other, trigger, patch] = readHistory(thread, [
      restore("checked", item("check", "completed", 0, "ordinary", workspace, "different-command")),
      restore("next", item("genuine", "completed", 0, report)),
      restore("edited", {
        type: "fileChange",
        id: "change",
        status: "completed",
        changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
      }),
    ]);
    const replacement = other.events[0];
    if (replacement.type !== "commandCompleted") throw new Error("Expected command");
    replacement.check = { ...observed.check!, freshness };
    const input = [other, trigger, patch];
    const snapshot = structuredClone(input);
    const projected = checks.history(workspace, thread, input);
    expect(input).toEqual(snapshot);
    expect(projected[0]).toBe(other);
    expect(projected[1].events[0]).toMatchObject({ check: { freshness: "changedAfter" } });
    expect(projected[2].events[0]).toMatchObject({
      checksChanged: [{ threadId: thread, turnId: "next", itemId: "genuine" }],
    });
    expect(checks.history(workspace, thread, [retained])[0].events[0]).toMatchObject({
      check: { freshness: "unknown" },
    });
  },
);

test("a timed report in a foreign outer turn cannot seed the verified route", () => {
  const { workspace, thread, define, item, restore, checks } = scenario();
  define();
  const raw = item("check", "completed", 0, report);
  const [foreign] = readHistory(thread, [restore("checked", raw)]);
  foreign.threadId = "other-thread";
  const mixed = [foreign];
  expect(checks.history(workspace, thread, mixed)).toBe(mixed);
  const { observe, close } = checks.openLive(workspace, thread, new AbortController().signal);
  observe({ type: "turn", threadId: thread, turnId: "next" });
  const patch = readFileChangeEvent(
    "item/completed",
    {
      item: {
        type: "fileChange",
        id: "change",
        status: "completed",
        changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
      },
    },
    thread,
    "next",
  )!;
  expect(observe(patch)).toBe(patch);
  close();
});

test("stock Node TAP is invocation-bound in live and phone history, not inferred from today's config", () => {
  const { workspace, thread, define, item, emit, restore, history } = scenario();
  const command = "node --test --test-reporter=tap stock.test.cjs";
  define([{ ...entry, command, report: "tap" }]);
  const script = `const { test } = require('node:test');
const assert = require('node:assert/strict');
test('passes', () => assert.equal(1, 1));
test('unavailable', { skip: 'not applicable' }, () => assert.fail());
if (process.env.CB_FIXTURE_FAIL === 'yes') test('fails', () => assert.equal(1, 2));
`;
  writeFileSync(join(workspace, "stock.test.cjs"), script);
  for (const fail of [true, false]) {
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "stock.test.cjs"], {
      cwd: workspace,
      encoding: "utf-8",
      env: { ...process.env, CB_FIXTURE_FAIL: fail ? "yes" : "no" },
      timeout: 5_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(fail ? 1 : 0);
    expect(run.stderr).toBe("");
    const turnId = fail ? "first" : "rerun";
    const counts = { passed: 1, failed: fail ? 1 : 0, skipped: 1 };
    const status = fail ? "failed" : "completed";
    // Usual App Server command items need not carry timestamps. TAP is bound
    // by its actual observed start and the final aggregate, not receipt time.
    const raw = {
      ...item("a", status, run.status, run.stdout, workspace, command),
      startedAtMs: undefined,
      completedAtMs: undefined,
    };
    const started = emit(turnId, { ...raw, status: "inProgress", exitCode: null });
    const done = emit(turnId, raw);
    const phone = new MobileTranscript(thread, turnId);
    phone.observe(started);
    phone.observe(done);
    const restored = readHistory(thread, [restore(turnId, raw)], { workspace });
    const timeline = timelinePage(history(thread, [restore(turnId, raw)], { workspace })).lines;
    expect(timeline[0]).toMatchObject({
      check: { scope, counts, outcome: fail ? "failed" : "passed" },
    });
    expect(timeline).toEqual(phone.lines("stream"));
    expect(createProjectChecks().history(workspace, thread, restored)).toBe(restored);
    const altered = history(
      thread,
      [restore(turnId, { ...raw, aggregatedOutput: run.stdout + "# altered\n" })],
      { workspace },
    );
    expect(altered[0].events[0]).not.toHaveProperty("check");
    if (fail) {
      emit("wrapper", { ...raw, status: "inProgress", exitCode: null });
      expect(emit("wrapper", { ...raw, status: "completed", exitCode: 0 })).toMatchObject({
        status: "completed",
        exitCode: 0,
        check: { outcome: "unknown" },
      });
      expect(
        emit("wrapper", { ...raw, status: "completed", exitCode: 0 }).check,
      ).not.toHaveProperty("counts");
    }
  }
});

test.each([
  ["truncated plan", "TAP version 13\nok 1 - a\n1..1"],
  ["partial stream", "TAP version 13\n1..2\nok 1 - a\n"],
  ["open diagnostics", "TAP version 13\n1..1\nok 1 - a\n  ---\n  duration_ms: 1\n"],
  [
    "nested TAP disguised as diagnostics",
    "TAP version 13\nok 1 - a\n  ---\n  not ok 1 - child\n  ...\n1..1\n",
  ],
  ["mixed output", "TAP version 13\nok 1 - a\n1..1\ndone\n"],
  ["duplicate point", "TAP version 13\nok 1 - a\nok 1 - b\n1..2\n"],
  ["duplicate plan", "TAP version 13\n1..1\nok 1 - a\n1..1\n"],
  ["bailout", "TAP version 13\nok 1 - a\nBail out! stopped\n1..1\n"],
  ["nested stream", "TAP version 13\n    not ok 1 - nested\n    1..1\nok 1 - suite\n1..1\n"],
  ["TODO", "TAP version 13\nok 1 - a\nnot ok 2 - planned # TODO reason\n1..2\n"],
  ["all skipped", "TAP version 13\nok 1 - a # SKIP reason\n1..1\n"],
  ["empty plan", "TAP version 13\n1..0 # SKIP not applicable\n"],
  ["oversize", "TAP version 13\n# " + "x".repeat(32 * 1024) + "\nok 1 - a\n1..1\n"],
])("invalid or non-verifying TAP (%s) cannot claim success via exit 0", (_reason, output) => {
  const { define, item, emit } = scenario();
  define([{ ...entry, report: "tap" }]);
  emit("check", item("a", "inProgress", null));
  const result = emit("check", item("a", "completed", 0, output));
  expect(result).toMatchObject({ status: "completed", exitCode: 0, check: { outcome: "unknown" } });
  expect(result.check).not.toHaveProperty("counts");
});

test("plain configured commands keep their own exit outcomes without TAP inference", () => {
  const { define, item, emit } = scenario();
  const tap = "TAP version 13\r\n1..1\r\nok 1 - a\r\n";
  define([
    { ...entry, id: "plain", scope: undefined, report: undefined },
    { ...entry, id: "tap", command: "workspace-probe --tap", report: "tap" },
  ]);
  const run = spawnSync(process.execPath, ["-e", "process.exit(7)"], { timeout: 5_000 });
  expect(run.error).toBeUndefined();
  expect(run.status).toBe(7);
  const failed = emit("plain", item("a", "completed", run.status));
  expect(failed.check).toMatchObject({ id: "plain", outcome: "failed" });
  const passed = emit("plain", item("b", "completed", 0, tap));
  expect(passed.check).toMatchObject({ id: "plain", outcome: "passed" });
  expect(passed.check).not.toHaveProperty("counts");
  const configured = (
    id: string,
    status: CommandExecutionStatus,
    code: number | null,
    output: string,
  ) => item(id, status, code, output, undefined, "workspace-probe --tap");
  expect(emit("tap", configured("a", "completed", 0, tap)).check).toMatchObject({
    outcome: "unknown",
  });
  emit("tap", configured("b", "inProgress", null, ""));
  expect(emit("tap", configured("b", "completed", 0, tap)).check).toMatchObject({
    outcome: "passed",
    counts: { passed: 1, failed: 0, skipped: 0 },
  });
  emit("tap", configured("c", "inProgress", null, ""));
  const failedReporter = emit("tap", configured("c", "failed", 7, "reporter could not start"));
  expect(failedReporter.check).toMatchObject({ outcome: "failed" });
  expect(failedReporter.check).not.toHaveProperty("counts");
});

test("cold timed evidence in an explicitly configured subdirectory uses the authoritative command cwd", () => {
  const { workspace, thread, define, item, restore } = scenario();
  const dir = join(workspace, "subproject");
  mkdirSync(dir);
  define([{ ...entry, cwd: "subproject" }]);
  const command = item("a", "completed", 0, report, dir);
  const restored = readHistory(
    thread,
    [restore("check", command), restore("elsewhere", { ...command, cwd: workspace })],
    { workspace },
  );
  const cold = createProjectChecks().history(workspace, thread, restored);
  expect(cold[0].events[0]).toMatchObject({ check: { outcome: "passed", counts: { passed: 3 } } });
  expect(cold[1]).toBe(restored[1]);
  expect(timelinePage(cold).lines[0]).toMatchObject({
    role: "command",
    check: { outcome: "passed" },
  });
});
