import { diagnosticVersion } from "./diagnosticVersion.ts";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  connectedKinds,
  kinds,
  previousKinds,
  observationLimit,
  outcomes,
  ruleVersion,
} from "./capture.ts";
const maxLineBytes = 2048;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const origins = ["desktop", "desktop-child", "mobile", "sidechat"] as const;
const operations = [
  "command",
  "file",
  "mcp",
  "computer",
  "question",
  "connection",
  "other",
] as const;
const toolOutcomes = ["success", "completed", "failed"] as const;
const unstartedOutcomes = ["denied", "rejected", "unregistered"] as const;
const turnOutcomes = outcomes.filter((value) => value !== "unregistered");
const choiceOutcomes = ["success", "denied", "unknown"] as const;
const deliveryOutcomes = ["success", "failed"] as const;
const histogramBounds = [10, 100, 1000, 10000, 60000];
type TraceOwner = {
  origin: (typeof origins)[number];
  seen: Set<string>;
  result?: (typeof turnOutcomes)[number];
  recovered?: boolean;
  endMs?: number;
  waitCount?: number;
  waitAt?: number;
};
const lossFields = [
  "dropped",
  "unlinked",
  "incomplete",
  "correlation",
  "traceEvictions",
  "openUserWaits",
  "openStages",
  "pendingQueue",
] as const;
const metrics = [
  "events",
  "logical_submissions",
  "turn_fault_rate",
  "tool_success_rate",
  "first_tool_attempt_success_rate",
  "retry_tool_attempt_success_rate",
  "unstarted_tool_outcomes",
  "approvals",
  "questions",
  "host_delivery_not_device_display",
  "retained_turn_duration_ms",
  "first_text_ms",
  "user_wait_union_ms",
  "context_preparation_ms",
  "context_compaction_ms",
  "queue_wait_ms",
] as const;

type InvalidReason =
  | "invalid-input"
  | "invalid-format"
  | "unsupported-format"
  | "replayed"
  | "ownership-conflict"
  | "invalid-evidence"
  | "metric-mismatch";
type IncompleteReason = "no-details" | "window-loss" | "legacy-rules";
type Unknown = { observed: "unknown" };
export type ToolReceipt = {
  operation: (typeof operations)[number];
  outcome: (typeof toolOutcomes)[number];
};
type Decision = {
  attempt: string;
  receipt: ToolReceipt;
  selection: Unknown;
  target: Unknown;
  parameters: Unknown;
};
export type AssessmentTemplate = {
  task: string;
  children?: string[];
  decisions: Decision[];
  criteria: [];
  necessarySteps: [];
};
/** Only editable fields belong in the review file. Re-read receipts from the archive. */
export function editableTemplate(task: AssessmentTemplate) {
  return {
    task: task.task,
    criteria: task.criteria,
    necessarySteps: task.necessarySteps,
    ...(task.children && {
      childReview: {
        coverage: "unknown",
        effects: [],
        children: task.children.map((child) => ({ child, reviewed: false })),
      },
    }),
    decisions: task.decisions.map(({ attempt, selection, target, parameters }) => ({
      attempt,
      selection,
      target,
      parameters,
    })),
  };
}
type ToolSuccess = { numerator: number; denominator: number };
export type ExportVerification = { toolSuccess: ToolSuccess } & (
  | { status: "complete"; complete: true; templates: AssessmentTemplate[]; reason?: never }
  | { status: "incomplete"; complete: false; reason: IncompleteReason; templates?: never }
  | { status: "invalid"; complete: false; reason: InvalidReason; templates?: never }
);

class InvalidExport extends Error {
  readonly reason: InvalidReason;

  constructor(reason: InvalidReason) {
    super(reason);
    this.reason = reason;
  }
}

function requireFact(
  condition: unknown,
  reason: InvalidReason = "invalid-format",
): asserts condition {
  if (!condition) throw new InvalidExport(reason);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function object(value: unknown): Record<string, unknown> {
  requireFact(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function keys(row: Record<string, unknown>, allowed: readonly string[]) {
  requireFact(Object.keys(row).every((key) => allowed.includes(key)));
}

function counters<T extends string>(value: unknown, fields: readonly T[]) {
  const row = object(value);
  keys(row, fields);
  requireFact(fields.every((field) => count(row[field])));
  return row as Record<T, number>;
}

function json(text: string): Record<string, unknown> {
  try {
    return object(JSON.parse(text) as unknown);
  } catch {
    throw new InvalidExport("invalid-format");
  }
}

async function readText(path: string, limit: number) {
  const initial = await lstat(path);
  requireFact(initial.isFile() && initial.size <= limit, "invalid-input");
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat();
    requireFact(
      stat.isFile() && initial.ino === stat.ino && initial.dev === stat.dev && stat.size <= limit,
      "invalid-input",
    );
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    requireFact(total === stat.size, "invalid-input");
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, total));
    } catch {
      throw new InvalidExport("invalid-format");
    }
  } finally {
    await handle.close();
  }
}

function lines(text: string, limit: number) {
  if (!text) return [];
  requireFact(text.endsWith("\n"));
  const rows = text.slice(0, -1).split("\n", limit + 1);
  requireFact(rows.length <= limit && rows.every((line) => line.length <= maxLineBytes));
  return rows.map(json);
}

function readManifest(row: Record<string, unknown>) {
  keys(row, [
    "applicationVersion",
    "engineVersion",
    "ruleVersion",
    "capabilities",
    "aggregateWindow",
    "detailWindow",
    "loss",
  ]);
  const { applicationVersion, engineVersion } = row;
  const legacy = row.ruleVersion === 3;
  const lifecycle = row.ruleVersion === ruleVersion;
  requireFact(legacy || row.ruleVersion === 4 || lifecycle, "unsupported-format");
  requireFact(
    typeof applicationVersion === "string" &&
      (applicationVersion === "unknown" ||
        diagnosticVersion(applicationVersion) === applicationVersion),
  );
  requireFact(
    engineVersion === null ||
      (typeof engineVersion === "string" && diagnosticVersion(engineVersion) === engineVersion),
  );
  const capabilities = object(row.capabilities);
  const expected = {
    nativeToolInternals: false,
    toolAttemptRoles: false,
    toolRegistrationOutcomes: false,
    dynamicToolFailureExecutionEvidence: false,
    toolAttemptEvidence: "matched-item-and-known-result",
    contextPreparation: false,
    mobileTraceCorrelation: "fresh-owned-submission-only",
    mobileOwnedReceiptReconciliation: true,
    mobileDisplayReceipt: false,
    mobileTransportEvidence: "host-response-only",
    engineVersionAvailable: engineVersion !== null,
    modelWaitAttribution: false,
  };
  const expectedKinds = lifecycle
    ? connectedKinds
    : previousKinds.filter((kind) => kind !== "started");
  const declaredKinds: unknown = capabilities.executionKinds;
  requireFact(
    Object.keys(capabilities).length === Object.keys(expected).length + 1 &&
      Object.entries(expected).every(([name, value]) => capabilities[name] === value) &&
      Array.isArray(declaredKinds) &&
      declaredKinds.length === expectedKinds.length &&
      new Set(declaredKinds).size === expectedKinds.length &&
      expectedKinds.every((kind) => declaredKinds.includes(kind)),
    "unsupported-format",
  );
  const aggregate = object(row.aggregateWindow);
  keys(aggregate, ["firstSequence", "lastSequence", "fromOffsetMs", "toOffsetMs"]);
  const { lastSequence: upper, toOffsetMs: until } = aggregate;
  requireFact(
    count(upper) &&
      count(until) &&
      aggregate.fromOffsetMs === 0 &&
      aggregate.firstSequence === (upper ? 1 : null),
  );
  const fields = legacy ? lossFields : ([...lossFields, "openTurns"] as const);
  const loss = counters(row.loss, fields);
  if (row.detailWindow === null) return { upper, until, lifecycle, detail: undefined };
  const detail = object(row.detailWindow);
  keys(detail, [
    "firstSequence",
    "lastSequence",
    "overwrittenBeforeSnapshot",
    "missingDuringExport",
    "completeForAggregateWindow",
  ]);
  const { overwrittenBeforeSnapshot: overwritten, missingDuringExport: missing } = detail;
  requireFact(
    count(overwritten) && count(missing) && overwritten <= upper && detail.lastSequence === upper,
  );
  const retained = upper - overwritten;
  requireFact(
    retained <= observationLimit &&
      (!upper || retained > 0) &&
      missing <= retained &&
      detail.firstSequence === (upper ? overwritten + 1 : null),
  );
  const complete = overwritten === 0 && missing === 0 && fields.every((field) => loss[field] === 0);
  requireFact(detail.completeForAggregateWindow === complete, "invalid-evidence");
  return {
    upper,
    until,
    lifecycle,
    detail: { lifecycle, overwritten, missing, complete: complete && !legacy, legacy },
  };
}

function readMetrics(rows: Record<string, unknown>[], lifecycle: boolean) {
  const byMetric = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    requireFact(member(metrics, row.metric));
    requireFact(!byMetric.has(row.metric), "replayed");
    byMetric.set(row.metric, row);
  }
  requireFact(byMetric.size === metrics.length);
  function metric(name: (typeof metrics)[number], fields: readonly string[]) {
    const row = byMetric.get(name)!;
    keys(row, ["metric", ...fields]);
    return row;
  }
  function counts<T extends string>(row: Record<string, unknown>, fields: readonly T[]) {
    requireFact(fields.every((field) => count(row[field])));
    return Object.fromEntries(fields.map((field) => [field, row[field]])) as Record<T, number>;
  }
  function role(name: "first_tool_attempt_success_rate" | "retry_tool_attempt_success_rate") {
    const row = metric(name, ["available", "numerator", "denominator", "outcomes"]);
    if (row.available === false) {
      requireFact(row.numerator === null && row.denominator === null && row.outcomes === null);
      return null;
    }
    requireFact(row.available === true);
    return {
      ...counts(row, ["numerator", "denominator"]),
      outcomes: counters(row.outcomes, toolOutcomes),
    };
  }
  function histogram(
    name:
      | "retained_turn_duration_ms"
      | "first_text_ms"
      | "user_wait_union_ms"
      | "context_compaction_ms"
      | "queue_wait_ms",
  ) {
    const row = metric(name, [
      "count",
      "sumMs",
      "upperBoundsMs",
      "buckets",
      ...(name === "queue_wait_ms" ? ["cancelled"] : []),
    ]);
    const { count: total, sumMs, upperBoundsMs, buckets } = row;
    requireFact(
      count(total) &&
        typeof sumMs === "number" &&
        Number.isFinite(sumMs) &&
        sumMs >= 0 &&
        Array.isArray(upperBoundsMs) &&
        upperBoundsMs.length === histogramBounds.length &&
        histogramBounds.every((bound, index) => upperBoundsMs[index] === bound) &&
        Array.isArray(buckets) &&
        buckets.length === histogramBounds.length + 1 &&
        (buckets as unknown[]).every(count) &&
        (name !== "queue_wait_ms" || count(row.cancelled)),
    );
    return { count: total, sumMs, buckets, cancelled: row.cancelled };
  }
  const tool = metric("tool_success_rate", [
    "numerator",
    "denominator",
    "started",
    ...(lifecycle ? ["pending", "unknown", "notExecuted"] : []),
    "outcomes",
    "operations",
  ]);
  const coverage = lifecycle ? counts(tool, ["pending", "unknown", "notExecuted"]) : undefined;
  const totals = counts(tool, ["numerator", "denominator", "started"]);
  if (coverage)
    requireFact(
      totals.started ===
        totals.denominator + coverage.pending + coverage.unknown + coverage.notExecuted,
      "invalid-evidence",
    );
  const turn = metric("turn_fault_rate", [
    "numerator",
    "denominator",
    "accepted",
    "unresolved",
    ...(lifecycle ? ["available", "unlinkedTerminals"] : []),
    "outcomes",
    "acceptedOutcomes",
  ]);
  const unlinkedTerminals = lifecycle ? counts(turn, ["unlinkedTerminals"]).unlinkedTerminals : 0;
  if (lifecycle)
    requireFact(
      count(turn.denominator) &&
        turn.available === (unlinkedTerminals === 0 && turn.denominator > 0),
      "invalid-evidence",
    );
  const unstarted = object(metric("unstarted_tool_outcomes", ["outcomes"]).outcomes);
  keys(unstarted, unstartedOutcomes);
  requireFact(
    count(unstarted.denied) &&
      count(unstarted.rejected) &&
      (unstarted.unregistered === null ||
        (count(unstarted.unregistered) && unstarted.unregistered > 0)),
  );
  requireFact(metric("context_preparation_ms", ["available"]).available === false);

  return {
    tool: {
      ...totals,
      coverage,
      outcomes: counters(tool.outcomes, toolOutcomes),
      operations: counters(tool.operations, operations),
    },
    turn: {
      unlinkedTerminals,
      ...counts(turn, ["numerator", "denominator", "accepted", "unresolved"]),
      outcomes: counters(turn.outcomes, turnOutcomes),
      acceptedOutcomes: counters(turn.acceptedOutcomes, turnOutcomes),
    },
    submissions: counts(metric("logical_submissions", ["count", "accepted", "recovered"]), [
      "count",
      "accepted",
      "recovered",
    ]),
    unstarted: {
      denied: unstarted.denied,
      rejected: unstarted.rejected,
      unregistered: unstarted.unregistered ?? 0,
    },
    events: lifecycle
      ? counters(metric("events", ["counts"]).counts, kinds)
      : {
          ...counters(metric("events", ["counts"]).counts, previousKinds),
          child: 0,
          connection: 0,
        },
    first: role("first_tool_attempt_success_rate"),
    retry: role("retry_tool_attempt_success_rate"),
    approvals: counters(metric("approvals", ["outcomes"]).outcomes, choiceOutcomes),
    questions: counters(metric("questions", ["outcomes"]).outcomes, choiceOutcomes),
    delivery: counters(
      metric("host_delivery_not_device_display", ["outcomes"]).outcomes,
      deliveryOutcomes,
    ),
    retainedDuration: histogram("retained_turn_duration_ms"),
    firstText: histogram("first_text_ms"),
    queueWait: histogram("queue_wait_ms"),
    userWait: histogram("user_wait_union_ms"),
    compaction: histogram("context_compaction_ms"),
  };
}

function optionalId(value: unknown) {
  if (value === undefined) return;
  requireFact(typeof value === "string" && uuid.test(value));
  return value;
}

function increments<T extends string>(fields: readonly T[]) {
  return Object.fromEntries(fields.map((field) => [field, 0])) as Record<T, number>;
}

function readSpans(
  rows: Record<string, unknown>[],
  window: NonNullable<ReturnType<typeof readManifest>["detail"]>,
  upper: number,
  until: number,
) {
  const eventCounts = increments(kinds);
  const toolCounts = increments(toolOutcomes);
  let toolStarts = 0;
  let notExecuted = 0;
  const byOperation = increments(operations);
  const traces = new Map<string, TraceOwner>();
  const unstarted = increments(unstartedOutcomes);
  const approvals = increments(choiceOutcomes);
  const questions = increments(choiceOutcomes);
  const delivery = increments(deliveryOutcomes);
  const first = increments(toolOutcomes);
  const retry = increments(toolOutcomes);
  const firstText: number[] = [];
  const queueWait: number[] = [];
  const userWait: number[] = [];
  const compaction: number[] = [];
  let cancelled = 0;
  const ids = new Map<string, string>();
  const items = new Map<
    string,
    {
      trace: string;
      kind: (typeof kinds)[number];
      operation?: string;
      startedAt: number;
      ended: boolean;
      role?: "first" | "retry";
    }
  >();
  const attempts = new Map<string, string>();
  const queues = new Map<string, { parent?: string; origin: string; ended: boolean }>();
  const templates = new Map<string, AssessmentTemplate>();
  const sequences = new Set<number>();
  let priorGap = window.overwritten > 0;
  let missing = 0;
  let offset = 0;
  const seenOnce = ["submitted", "accepted", "started", "firstText", "dispatched"] as const;
  function identity(value: string | undefined, domain: string) {
    if (!value) return;
    const previous = ids.get(value);
    requireFact(!previous || previous === domain, "ownership-conflict");
    ids.set(value, domain);
  }
  for (const [index, row] of rows.entries()) {
    const { sequence } = row;
    requireFact(count(sequence) && sequence > 0);
    requireFact(!sequences.has(sequence), "replayed");
    sequences.add(sequence);
    // Each sequence has one ordered slot, even when its contents were overwritten during export.
    requireFact(
      sequence === window.overwritten + index + 1 && sequence <= upper,
      "invalid-evidence",
    );
    if (row.missing === true) {
      keys(row, ["sequence", "missing"]);
      missing++;
      priorGap = true;
      continue;
    }
    keys(row, [
      "sequence",
      "offsetMs",
      "trace",
      "parent",
      "item",
      "attempt",
      "queue",
      "kind",
      "origin",
      "outcome",
      "operation",
      "phase",
      "durationMs",
      "attemptRole",
      "incomplete",
    ]);
    const {
      kind,
      origin,
      outcome,
      operation,
      phase,
      durationMs,
      attemptRole,
      incomplete,
      offsetMs,
    } = row;
    requireFact(
      member(kinds, kind) &&
        (window.lifecycle || member(previousKinds, kind)) &&
        member(origins, origin) &&
        count(offsetMs) &&
        offsetMs >= offset &&
        offsetMs <= until &&
        (outcome === undefined || member(outcomes, outcome)) &&
        (operation === undefined || member(operations, operation)) &&
        (phase === undefined || phase === "start" || phase === "end") &&
        (durationMs === undefined || count(durationMs)) &&
        (attemptRole === undefined || attemptRole === "first" || attemptRole === "retry") &&
        (incomplete === undefined || incomplete === true),
    );
    offset = offsetMs;
    eventCounts[kind]++;
    const trace = optionalId(row.trace),
      parent = optionalId(row.parent),
      item = optionalId(row.item),
      attempt = optionalId(row.attempt),
      queue = optionalId(row.queue);
    identity(trace, "trace");
    identity(parent, "trace");
    identity(item, "item");
    identity(attempt, "attempt");
    identity(queue, "queue");
    requireFact(
      !parent || (parent !== trace && (traces.has(parent) || priorGap)),
      "ownership-conflict",
    );
    if (kind === "queued" || kind === "dispatched") {
      requireFact(queue || incomplete, "invalid-evidence");
      if (queue) {
        const end = kind === "dispatched" || outcome === "cancelled";
        const known = queues.get(queue);
        if (known) {
          requireFact(
            known.origin === origin && (!known.parent || !parent || known.parent === parent),
            "ownership-conflict",
          );
          requireFact(!known.ended && end, "replayed");
          known.ended = true;
        } else {
          requireFact(!end || priorGap, "invalid-evidence");
          queues.set(queue, { parent, origin, ended: end });
        }
      }
    } else requireFact(!queue, "invalid-evidence");
    requireFact(!window.complete || (!incomplete && (trace || queue)), "invalid-evidence");
    if (trace) {
      let owner = traces.get(trace);
      if (!owner) {
        requireFact(kind === "submitted" || priorGap || incomplete, "ownership-conflict");
        traces.set(trace, (owner = { origin, seen: new Set() }));
      }
      requireFact(owner.origin === origin, "ownership-conflict");
      if (member(seenOnce, kind)) {
        requireFact(!owner.seen.has(kind), "replayed");
        owner.seen.add(kind);
      }
      if (window.complete) {
        if (kind === "submitted")
          templates.set(trace, { task: trace, decisions: [], criteria: [], necessarySteps: [] });
        if (kind === "firstText" && count(durationMs)) firstText.push(durationMs);
        if (kind === "terminal" || kind === "reconciled") {
          requireFact(
            member(turnOutcomes, outcome) && owner.result !== "conflict",
            "invalid-evidence",
          );
          if (owner.result === outcome) {
            requireFact(owner.endMs === undefined && count(durationMs), "replayed");
            owner.endMs = durationMs;
          } else {
            requireFact(
              !owner.result || owner.result === "unknown" || outcome === "conflict",
              "invalid-evidence",
            );
            owner.result = outcome;
            owner.endMs = outcome === "conflict" ? undefined : durationMs;
            owner.recovered = kind === "reconciled" && outcome === "completed";
          }
        }
        if (phase === "end" && (kind === "approval" || kind === "question")) {
          const choices = kind === "approval" ? approvals : questions;
          choices[outcome === "success" || outcome === "denied" ? outcome : "unknown"]++;
        }
      }
    }
    if (window.complete) {
      if (kind === "delivery" && member(deliveryOutcomes, outcome)) delivery[outcome]++;
      if (queue && kind === "queued" && outcome === "cancelled") cancelled++;
      if (queue && kind === "dispatched") {
        requireFact(count(durationMs), "invalid-evidence");
        queueWait.push(durationMs);
      }
    }
    if (kind === "connection") {
      requireFact(
        !item &&
          !attempt &&
          !parent &&
          phase === undefined &&
          operation === undefined &&
          outcome === undefined &&
          durationMs === undefined &&
          attemptRole === undefined,
        "invalid-evidence",
      );
      continue;
    }
    if (kind === "child")
      requireFact(
        !parent &&
          outcome === undefined &&
          durationMs === undefined &&
          operation === undefined &&
          attemptRole === undefined,
        "invalid-evidence",
      );
    const stage =
      !window.legacy &&
      (kind === "approval" ||
        kind === "question" ||
        kind === "wait" ||
        kind === "child" ||
        kind === "compaction");
    requireFact(kind === "tool" || (!attempt && (stage || !item)), "invalid-evidence");
    if (kind !== "tool" && !stage) continue;
    if (kind === "tool") requireFact(operation !== undefined, "invalid-format");
    if (!item) {
      requireFact(!attempt && incomplete, "invalid-evidence");
      continue;
    }
    requireFact(trace && phase, "invalid-evidence");
    const known = items.get(item);
    if (known) {
      requireFact(
        known.trace === trace &&
          known.kind === kind &&
          (kind !== "tool" || operation === known.operation),
        "ownership-conflict",
      );
      requireFact(!known.ended && phase === "end", "replayed");
      known.ended = true;
    } else
      items.set(item, {
        trace,
        kind,
        operation,
        startedAt: offsetMs,
        ended: phase === "end",
        role: attemptRole,
      });
    if (kind !== "tool") {
      if (phase === "end") requireFact(known || priorGap || incomplete, "invalid-evidence");
      if (window.complete) {
        if (kind === "child" && known) {
          const template = templates.get(trace);
          requireFact(template, "ownership-conflict");
          (template.children ??= []).push(item);
        }
        if (kind === "compaction" && known)
          compaction.push(durationMs ?? offsetMs - known.startedAt);
        if (kind === "approval" || kind === "question") {
          const owner = traces.get(trace)!;
          if (phase === "start") {
            owner.waitAt ??= offsetMs;
            owner.waitCount = (owner.waitCount ?? 0) + 1;
          } else {
            requireFact(known && owner.waitCount && owner.waitAt !== undefined, "invalid-evidence");
            if (--owner.waitCount === 0) {
              userWait.push(offsetMs - owner.waitAt);
              owner.waitAt = undefined;
            }
          }
        }
      }
      continue;
    }
    requireFact(operation !== undefined, "invalid-format");
    if (phase === "start") toolStarts++;
    const confirmed = phase === "end" && member(toolOutcomes, outcome);
    if (!attempt) {
      if (phase === "end") {
        if (member(unstartedOutcomes, outcome)) {
          if (known) notExecuted++;
          unstarted[outcome]++;
        } else requireFact(incomplete && (!confirmed || !known), "invalid-evidence");
      }
      continue;
    }
    const priorItem = attempts.get(attempt);
    requireFact(!priorItem || priorItem === item, "ownership-conflict");
    requireFact(!priorItem, "replayed");
    attempts.set(attempt, item);
    requireFact(confirmed && (known || priorGap), "invalid-evidence");
    if (!known) continue;
    toolCounts[outcome]++;
    byOperation[operation]++;
    const role = known.role ?? attemptRole;
    if (role === "first") first[outcome]++;
    if (role === "retry") retry[outcome]++;
    templates.get(trace)?.decisions.push({
      attempt,
      receipt: { operation, outcome },
      selection: { observed: "unknown" },
      target: { observed: "unknown" },
      parameters: { observed: "unknown" },
    });
  }
  requireFact(
    rows.length === upper - window.overwritten && missing === window.missing,
    "invalid-evidence",
  );
  requireFact(
    !window.complete ||
      ([...items.values()].every((item) => item.ended) &&
        [...queues.values()].every((queue) => queue.ended) &&
        [...traces.values()].every(
          (trace) => trace.result && trace.result !== "unknown" && trace.result !== "conflict",
        )),
    "invalid-evidence",
  );
  const numerator = toolCounts.success + toolCounts.completed;
  return {
    eventCounts,
    toolCounts,
    toolStarts,
    notExecuted,
    byOperation,
    toolSuccess: { numerator, denominator: numerator + toolCounts.failed },
    templates: [...templates.values()],
    traces: traces.values(),
    unstarted,
    approvals,
    questions,
    delivery,
    first,
    retry,
    firstText,
    queueWait,
    userWait,
    compaction,
    cancelled,
  };
}

function reconcile(metric: ReturnType<typeof readMetrics>, sample: ReturnType<typeof readSpans>) {
  const equal = <T extends string>(
    fields: readonly T[],
    actual: Record<T, number>,
    expected: Record<T, number>,
  ) => fields.every((field) => actual[field] === expected[field]);
  const turn = increments(turnOutcomes);
  const acceptedTurn = increments(turnOutcomes);
  const retainedDuration: number[] = [];
  let accepted = 0,
    unresolved = 0,
    recovered = 0;
  for (const trace of sample.traces) {
    if (trace.result) turn[trace.result]++;
    if (trace.recovered) recovered++;
    if (trace.endMs !== undefined) retainedDuration.push(trace.endMs);
    if (!trace.seen.has("accepted") && !trace.seen.has("started")) continue;
    accepted++;
    if (trace.result) acceptedTurn[trace.result]++;
    if (!trace.result || trace.result === "unknown" || trace.result === "conflict") unresolved++;
  }
  function role(row: typeof metric.first, values: typeof sample.first) {
    const numerator = values.success + values.completed;
    const denominator = numerator + values.failed;
    return denominator
      ? row?.numerator === numerator &&
          row.denominator === denominator &&
          equal(toolOutcomes, row.outcomes, values)
      : row === null;
  }
  function histogram(row: typeof metric.firstText, values: number[]) {
    const buckets = Array<number>(histogramBounds.length + 1).fill(0);
    let sum = 0;
    for (const value of values) {
      sum += value;
      const index = histogramBounds.findIndex((bound) => value <= bound);
      buckets[index === -1 ? histogramBounds.length : index]++;
    }
    return (
      row.count === values.length &&
      row.sumMs === sum &&
      buckets.every((value, index) => value === row.buckets[index])
    );
  }
  const { toolSuccess } = sample;
  requireFact(
    metric.turn.unlinkedTerminals === 0 &&
      metric.tool.numerator === toolSuccess.numerator &&
      metric.tool.denominator === toolSuccess.denominator &&
      (metric.tool.coverage
        ? metric.tool.started === sample.toolStarts &&
          metric.tool.coverage.notExecuted === sample.notExecuted &&
          metric.tool.coverage.pending === 0 &&
          metric.tool.coverage.unknown === 0
        : metric.tool.started === toolSuccess.denominator) &&
      equal(toolOutcomes, metric.tool.outcomes, sample.toolCounts) &&
      equal(operations, metric.tool.operations, sample.byOperation) &&
      equal(kinds, metric.events, sample.eventCounts) &&
      equal(unstartedOutcomes, metric.unstarted, sample.unstarted) &&
      metric.submissions.count === sample.templates.length &&
      metric.submissions.accepted === accepted &&
      metric.submissions.recovered === recovered &&
      metric.turn.accepted === accepted &&
      metric.turn.unresolved === unresolved &&
      metric.turn.numerator === acceptedTurn.failed &&
      metric.turn.denominator ===
        acceptedTurn.failed + acceptedTurn.completed + acceptedTurn.success &&
      equal(turnOutcomes, metric.turn.outcomes, turn) &&
      equal(turnOutcomes, metric.turn.acceptedOutcomes, acceptedTurn) &&
      equal(choiceOutcomes, metric.approvals, sample.approvals) &&
      equal(choiceOutcomes, metric.questions, sample.questions) &&
      equal(deliveryOutcomes, metric.delivery, sample.delivery) &&
      role(metric.first, sample.first) &&
      role(metric.retry, sample.retry) &&
      histogram(metric.firstText, sample.firstText) &&
      histogram(metric.retainedDuration, retainedDuration) &&
      histogram(metric.queueWait, sample.queueWait) &&
      histogram(metric.userWait, sample.userWait) &&
      histogram(metric.compaction, sample.compaction) &&
      metric.queueWait.cancelled === sample.cancelled,
    "metric-mismatch",
  );
}

/** Verify consistency of an extracted export, not authenticity. This format is unsigned. */
export async function verifyExport(directory: string): Promise<ExportVerification> {
  try {
    requireFact(!/^[\\/]{2}/.test(directory), "invalid-input");
    const root = await realpath(directory);
    requireFact(!/^[\\/]{2}/.test(root) && (await lstat(root)).isDirectory(), "invalid-input");
    const { upper, until, detail, lifecycle } = readManifest(
      json(await readText(join(root, "manifest.json"), 8192)),
    );
    const metric = readMetrics(
      lines(
        await readText(join(root, "metrics.jsonl"), metrics.length * maxLineBytes),
        metrics.length,
      ),
      lifecycle,
    );
    if (!detail)
      return {
        status: "incomplete",
        complete: false,
        reason: "no-details",
        toolSuccess: { numerator: 0, denominator: 0 },
      };
    const sample = readSpans(
      lines(
        await readText(join(root, "spans.jsonl"), observationLimit * maxLineBytes),
        observationLimit,
      ),
      detail,
      upper,
      until,
    );
    const { toolSuccess } = sample;
    if (!detail.complete)
      return {
        status: "incomplete",
        complete: false,
        reason: detail.legacy ? "legacy-rules" : "window-loss",
        toolSuccess,
      };
    reconcile(metric, sample);
    return { status: "complete", complete: true, toolSuccess, templates: sample.templates };
  } catch (error) {
    return {
      status: "invalid",
      complete: false,
      reason: error instanceof InvalidExport ? error.reason : "invalid-input",
      toolSuccess: { numerator: 0, denominator: 0 },
    };
  }
}
