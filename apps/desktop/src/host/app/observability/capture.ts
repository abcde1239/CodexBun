import { createHmac, randomBytes } from "node:crypto";
import type { ExecutionObservation } from "../../orchestration/execution/observation.ts";

export const previousKinds = [
  "submitted",
  "accepted",
  "queued",
  "dispatched",
  "compaction",
  "started",
  "firstText",
  "terminal",
  "tool",
  "approval",
  "question",
  "wait",
  "reconciled",
  "delivery",
] as const satisfies readonly ExecutionObservation["kind"][];
export const kinds = [...previousKinds, "connection", "child"] as const;
// The legacy started alias is accepted on input, but has no live source.
export const connectedKinds = kinds.filter((kind) => kind !== "started");
const origins = ["desktop", "desktop-child", "mobile", "sidechat"] as const;
export const outcomes = [
  "completed",
  "interrupted",
  "failed",
  "conflict",
  "unknown",
  "success",
  "denied",
  "cancelled",
  "rejected",
  "unregistered",
] as const;
const operations = [
  "command",
  "file",
  "mcp",
  "computer",
  "question",
  "connection",
  "other",
] as const;
const phases = ["start", "end"] as const;
const roles = ["first", "retry"] as const;
type Outcome = (typeof outcomes)[number];
type Span = {
  sequence: number;
  offsetMs: number;
  trace?: number;
  parent?: number;
  item?: number;
  attempt?: number;
  queue?: number;
  kind: (typeof kinds)[number];
  origin: (typeof origins)[number];
  outcome?: Outcome;
  operation?: (typeof operations)[number];
  phase?: (typeof phases)[number];
  durationMs?: number;
  attemptRole?: "first" | "retry";
  incomplete?: true;
};

type Trace = {
  id: number;
  origin: (typeof origins)[number];
  seen: number;
  accepted: boolean;
  incomplete: boolean;
  result?: Exclude<Outcome, "unregistered">;
  recovered?: boolean;
  endMs?: number;
  seenDelivery?: Outcome;
  waitAt?: number;
  waitCount?: number;
  waitLoss?: true;
  operations?: Map<string, CorrelatedOperation>;
  openOperations?: number;
  openTools?: number;
};

type CorrelatedOperation = {
  id: number;
  at?: number; // Undefined means closed. Keep the identity to reject replays.
  operation?: Span["operation"];
  role?: Span["attemptRole"];
};

export const observationLimit = 4096;
const traceLimit = 256;
export const ruleVersion = 5;

function member<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

function key(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function elapsed(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(Number.MAX_SAFE_INTEGER, Math.round(value))
    : undefined;
}

function counters<T extends string>(values: readonly T[]): Record<T, number> {
  return Object.fromEntries(values.map((value) => [value, 0])) as Record<T, number>;
}

// Bounded membership for retired identities: a false positive loses coverage rather than
// double-counting a replay. Collisions cannot create or authorize a business relationship.
function retiredIdentities() {
  const bits = new Uint32Array(4096);
  function test(hash: number, remember: boolean) {
    const index = hash & 131071;
    const word = index >>> 5;
    const bit = 1 << (index & 31);
    const seen = Boolean(bits[word] & bit);
    if (remember) bits[word] |= bit;
    return seen;
  }
  return (key: number, remember: boolean) => {
    const a = Math.imul(key ^ (key >>> 16), 0x45d9f3b);
    const b = Math.imul(key ^ (key >>> 11), 0x27d4eb2d);
    if (!remember) return test(a, false) && test(b, false) && test(a + b, false);
    test(a, true);
    test(b, true);
    test(a + b, true);
    return true;
  };
}

const bands = [10, 100, 1000, 10000, 60000];
function histogram() {
  let count = 0;
  let sumMs = 0;
  const buckets = Array.from({ length: bands.length + 1 }, () => 0);
  return {
    add(ms: number) {
      let index = 0;
      while (index < bands.length && ms > bands[index]) index++;
      buckets[index]++;
      count++;
      sumMs += ms;
    },
    snapshot: () => ({ count, sumMs, upperBoundsMs: bands, buckets: [...buckets] }),
  };
}

export function createCapture(now: () => number, limit = observationLimit, tracesMax = traceLimit) {
  const started = now();
  const ring = Array.from<unknown, Span | undefined>({ length: limit }, () => undefined);
  const traces = new Map<number, Trace>();
  const operationSalt = randomBytes(32);
  // One keyed digest per operation observation. Bun HMAC instances are single-use.
  const digest =
    typeof Bun !== "undefined" && typeof Bun.CryptoHasher === "function"
      ? (id: string) =>
          new Bun.CryptoHasher("sha256", operationSalt).update(id).digest("hex").slice(0, 32)
      : (id: string) => createHmac("sha256", operationSalt).update(id).digest("hex").slice(0, 32);
  const pendingQueue = new Map<string | number, { id: number; at: number; parent: number }>();
  const retired = retiredIdentities();
  let highestRetired = 0;
  const events = counters(kinds);
  const turnOutcomes = outcomes.filter((value) => value !== "unregistered");
  const results = counters(turnOutcomes);
  const acceptedResults = counters(turnOutcomes);
  const tools = counters(["completed", "success", "failed"] as const);
  const firstTool = { ...tools };
  const retryTool = { ...tools };
  const unstartedTool = { denied: 0, rejected: 0, unregistered: 0 };
  const approvals = { success: 0, denied: 0, unknown: 0 };
  const questions = { ...approvals };
  const delivery = { success: 0, failed: 0 };
  const toolOperations = counters(operations);
  const firstText = histogram();
  const userWait = histogram();
  const compaction = histogram();
  const queueWait = histogram();
  let sequences = 0;
  let traceIds = 0;
  let itemIds = 0;
  let retainedOperations = 0;
  let queueIds = 0;
  // Item starts are not proof that a process ran. Keep refused and uncertain
  // launches separate from matched results, including after trace retirement.
  let toolStarts = 0;
  let notExecuted = 0;
  let pendingTools = 0;
  let submitted = 0;
  let accepted = 0;
  let unresolved = 0;
  let queueCancelled = 0;
  let unlinked = 0;
  let unlinkedTerminals = 0;
  let traceEvictions = 0;
  let correlationLoss = 0;
  let incomplete = 0;
  let recovered = 0;
  let dropped = 0;

  const offset = () => elapsed(now() - started) ?? 0;

  function settled(trace: Trace) {
    return trace.result && trace.result !== "unknown" && trace.result !== "conflict";
  }

  function retireTrace(key: number, trace: Trace) {
    highestRetired = Math.max(highestRetired, key);
    retired(key, true);
    // A forced eviction loses ownership of future receipts, unlike routine
    // reclamation of a settled trace. Keep that gap after open gauges shrink.
    if (!settled(trace) || trace.openOperations) correlationLoss++;
    pendingTools -= trace.openTools ?? 0;
    retainedOperations -= trace.operations?.size ?? 0;
    traces.delete(key);
    traceEvictions++;
  }

  function reclaimOperations(current: Trace) {
    // At this point every slot in the shared operation budget is used. Retire
    // one settled trace as a unit, preserving its spans and replay tombstone.
    for (const [key, trace] of traces) {
      if (trace !== current && settled(trace) && !trace.openOperations && trace.operations?.size) {
        retireTrace(key, trace);
        return true;
      }
    }
    return false;
  }

  function getTrace(key: number, origin: (typeof origins)[number], complete: boolean) {
    const existing = traces.get(key);
    if (existing) return existing.origin === origin ? existing : undefined;
    // A key above every retired identity is provably fresh. Only older,
    // out-of-order keys need the bounded replay filter (which can collide).
    if (key <= highestRetired && retired(key, false)) return;
    if (traces.size === tracesMax) {
      // Prefer dropping settled traces before active tool or user waits.
      let victim: [number, Trace] | undefined;
      for (const entry of traces) {
        victim ??= entry;
        if (settled(entry[1]) && !entry[1].openOperations) {
          victim = entry;
          break;
        }
      }
      if (victim) retireTrace(...victim);
    }
    const trace: Trace = {
      id: ++traceIds,
      origin,
      seen: 0,
      accepted: false,
      incomplete: !complete,
    };
    if (trace.incomplete) incomplete++;
    traces.set(key, trace);
    return trace;
  }

  // Only the trace that entered the accepted cohort can resolve its pending turn.
  function acceptedResult(outcome: Trace["result"], delta: number) {
    if (outcome) acceptedResults[outcome] += delta;
    if (!outcome || outcome === "unknown" || outcome === "conflict") unresolved += delta;
  }

  function record(event: ExecutionObservation) {
    const kind = member(kinds, event.kind);
    const origin = member(origins, event.origin);
    if (!kind || !origin) {
      dropped++;
      return;
    }
    const traceKey = key(event.traceKey);
    const trace =
      traceKey === undefined ? undefined : getTrace(traceKey, origin, kind === "submitted");
    const outcome = member(outcomes, event.outcome);
    const operation =
      member(operations, event.operation) ?? (kind === "tool" ? "other" : undefined);
    const phase = member(phases, event.phase);
    const durationMs = elapsed(event.durationMs);
    const rawOperation = event.operationId;
    const operationId =
      typeof rawOperation === "string" && rawOperation.length > 0 && rawOperation.length <= 128
        ? digest(rawOperation)
        : undefined;
    const parentKey = key(event.parentTraceKey);
    const parent = parentKey === undefined ? undefined : traces.get(parentKey)?.id;
    const attemptRole = member(roles, event.attemptRole);
    const time = offset();
    let item: number | undefined;
    let attempt: number | undefined;
    let queue: number | undefined;
    let observedDuration = durationMs;
    if (kind === "queued" || kind === "dispatched") {
      // Numeric row tokens and legacy caller-supplied IDs never share a key space.
      // Both require the original parent and share the same bounded FIFO budget.
      const queueKey =
        parentKey === undefined
          ? undefined
          : event.queueCorrelationKey !== undefined
            ? key(event.queueCorrelationKey)
            : operationId && `p${parentKey}:${operationId}`;
      const entry = queueKey === undefined ? undefined : pendingQueue.get(queueKey);
      const pending = entry?.parent === parentKey ? entry : undefined;
      if (kind === "queued" && outcome === "cancelled") {
        if (queueKey !== undefined && pending) {
          queue = pending.id;
          pendingQueue.delete(queueKey);
          queueCancelled++;
        }
      } else if (kind === "queued" && queueKey !== undefined && parentKey !== undefined) {
        if (entry) return;
        if (pendingQueue.size === tracesMax) {
          const oldest = pendingQueue.keys().next().value;
          if (oldest !== undefined) pendingQueue.delete(oldest);
          correlationLoss++;
        }
        queue = ++queueIds;
        pendingQueue.set(queueKey, { id: queue, at: time, parent: parentKey });
      } else if (
        queueKey !== undefined &&
        pending &&
        trace &&
        !(trace.seen & (1 << kinds.indexOf("dispatched")))
      ) {
        queue = pending.id;
        observedDuration = time - pending.at;
        queueWait.add(observedDuration);
        pendingQueue.delete(queueKey);
      }
    }
    if (!trace && !queue) {
      unlinked++;
      // Once a trace has retired, a late receipt cannot safely revise its
      // aggregate. Preserve the counts but withdraw the rate as evidence.
      if (kind === "terminal" || kind === "reconciled") unlinkedTerminals++;
    }

    let missing = (kind === "queued" || kind === "dispatched") && queue === undefined;
    if (trace) {
      switch (kind) {
        case "submitted":
        case "accepted":
        case "started":
        case "firstText":
        case "dispatched": {
          const bit = 1 << kinds.indexOf(kind);
          if (trace.seen & bit) return;
          trace.seen |= bit;
          if (kind === "submitted") submitted++;
          if ((kind === "accepted" || kind === "started") && !trace.accepted) {
            accepted++;
            acceptedResult(trace.result, 1);
            trace.accepted = true;
          }
          if (kind === "firstText" && durationMs !== undefined) firstText.add(durationMs);
          break;
        }
        case "terminal":
        case "reconciled": {
          const prior = trace.result;
          if (!outcome || outcome === "unregistered" || prior === "conflict") return;
          if (prior === outcome) {
            if (trace.endMs === undefined && durationMs !== undefined) trace.endMs = durationMs;
            else return;
          } else if (!prior || prior === "unknown" || outcome === "conflict") {
            if (trace.accepted) {
              acceptedResult(prior, -1);
              acceptedResult(outcome, 1);
            }
            if (prior) results[prior]--;
            results[outcome]++;
            trace.result = outcome;
            trace.endMs = outcome === "conflict" ? undefined : durationMs;
            if (trace.recovered) recovered--;
            trace.recovered = kind === "reconciled" && outcome === "completed";
            if (trace.recovered) recovered++;
          } else {
            // A late hint cannot replace a known outcome. Only an explicit conflict can revoke it.
            if (outcome === "unknown") return;
            missing = true;
          }
          break;
        }
        case "delivery":
          if (outcome && trace.seenDelivery === outcome) return;
          trace.seenDelivery = outcome;
          break;
        case "tool":
        case "compaction":
        case "child":
        case "wait":
        case "approval":
        case "question": {
          const user = kind === "approval" || kind === "question";
          if (!operationId || !phase) {
            if (user) trace.waitLoss = true;
            missing = true;
            break;
          }
          const operationKey = `${kind}:${operationId}`;
          const known = trace.operations?.get(operationKey);
          if (known && kind === "tool" && known.operation !== operation) {
            missing = true;
            break;
          }
          if (known && (known.at === undefined || phase === "start")) return;
          // Share one budget with the detail ring, rather than capping each trace.
          // Keep closed identities until trace retirement. Overflow replays must
          // not displace previously captured spans or count as fresh attempts.
          if (!known && retainedOperations >= limit && !reclaimOperations(trace)) {
            if (user) trace.waitLoss = true;
            correlationLoss++;
            return;
          }
          item = known?.id ?? ++itemIds;
          if (!known) {
            (trace.operations ??= new Map()).set(operationKey, {
              id: item,
              at: phase === "start" ? time : undefined,
              operation,
              role: attemptRole,
            });
            retainedOperations++;
          }
          if (phase === "start") {
            if (kind === "tool") {
              trace.openTools = (trace.openTools ?? 0) + 1;
              toolStarts++;
              pendingTools++;
            }
            trace.openOperations = (trace.openOperations ?? 0) + 1;
            if (user) {
              trace.waitCount = (trace.waitCount ?? 0) + 1;
              trace.waitAt ??= time;
            }
            break;
          }
          const at = known?.at;
          if (known) {
            if (kind === "tool") {
              trace.openTools = (trace.openTools ?? 1) - 1;
              pendingTools--;
            }
            known.at = undefined;
            trace.openOperations = (trace.openOperations ?? 1) - 1;
          }
          if (kind === "tool") {
            if (outcome === "denied" || outcome === "rejected" || outcome === "unregistered") {
              if (at !== undefined) notExecuted++;
              unstartedTool[outcome]++;
            } else if (
              at !== undefined &&
              (outcome === "success" || outcome === "completed" || outcome === "failed")
            ) {
              attempt = item;
              tools[outcome]++;
              toolOperations[operation ?? "other"]++;
              const role = known?.role ?? attemptRole;
              if (role === "first") firstTool[outcome]++;
              if (role === "retry") retryTool[outcome]++;
            } else missing = true;
          } else if (at === undefined) {
            if (user) trace.waitLoss = true;
            missing = true;
          } else if (kind === "compaction") {
            compaction.add(durationMs ?? time - at);
          } else if (user) {
            const left = (trace.waitCount ?? 1) - 1;
            trace.waitCount = left;
            if (!left && trace.waitAt !== undefined) {
              if (!trace.waitLoss) userWait.add(time - trace.waitAt);
              trace.waitAt = undefined;
            }
          }
          break;
        }
        default:
          break;
      }
    }
    if (kind === "delivery" && (outcome === "success" || outcome === "failed")) delivery[outcome]++;
    if (trace && !missing && phase === "end" && (kind === "approval" || kind === "question")) {
      const choices = kind === "approval" ? approvals : questions;
      choices[outcome === "success" || outcome === "denied" ? outcome : "unknown"]++;
    }
    if (missing) correlationLoss++;
    const sequence = ++sequences;
    events[kind]++;
    ring[(sequence - 1) % limit] = {
      sequence,
      offsetMs: time,
      trace: trace?.id,
      parent: parent === trace?.id ? undefined : parent,
      item,
      attempt,
      queue,
      kind,
      origin,
      outcome,
      operation,
      phase,
      durationMs: observedDuration,
      attemptRole,
      incomplete: (!trace && !queue) || trace?.incomplete || missing ? true : undefined,
    };
  }

  return {
    record,
    drop() {
      dropped++;
    },
    snapshot() {
      const normal = acceptedResults.completed + acceptedResults.success;
      const knownTool = (byOutcome: typeof tools) =>
        byOutcome.success + byOutcome.completed + byOutcome.failed;
      const roleRate = (metric: string, counts: typeof tools) => {
        const denominator = knownTool(counts);
        return denominator
          ? {
              metric,
              available: true,
              numerator: counts.success + counts.completed,
              denominator,
              outcomes: { ...counts },
            }
          : { metric, available: false, numerator: null, denominator: null, outcomes: null };
      };
      const currentDurations = histogram();
      let openWaits = 0;
      let openStages = 0;
      let openTurns = 0;
      for (const trace of traces.values()) {
        if (trace.endMs !== undefined) currentDurations.add(trace.endMs);
        if (trace.waitAt !== undefined) openWaits++;
        if (!settled(trace)) openTurns++;
        openStages += trace.openOperations ?? 0;
      }
      return {
        upper: sequences,
        lower: Math.max(1, sequences - limit + 1),
        elapsedMs: offset(),
        overwritten: Math.max(0, sequences - limit),
        dropped,
        traceEvictions,
        correlationLoss,
        unlinked,
        incomplete,
        openWaits,
        openStages,
        openTurns,
        pendingQueue: pendingQueue.size,
        metrics: [
          { metric: "events", counts: { ...events } },
          { metric: "logical_submissions", count: submitted, accepted, recovered },
          {
            metric: "turn_fault_rate",
            available: unlinkedTerminals === 0 && normal + acceptedResults.failed > 0,
            unlinkedTerminals,
            numerator: acceptedResults.failed,
            denominator: normal + acceptedResults.failed,
            accepted,
            unresolved,
            outcomes: { ...results },
            acceptedOutcomes: { ...acceptedResults },
          },
          {
            metric: "tool_success_rate",
            numerator: tools.success + tools.completed,
            denominator: knownTool(tools),
            started: toolStarts,
            pending: pendingTools,
            notExecuted,
            unknown: toolStarts - knownTool(tools) - pendingTools - notExecuted,
            outcomes: { ...tools },
            operations: { ...toolOperations },
          },
          roleRate("first_tool_attempt_success_rate", firstTool),
          roleRate("retry_tool_attempt_success_rate", retryTool),
          {
            metric: "unstarted_tool_outcomes",
            outcomes: { ...unstartedTool, unregistered: unstartedTool.unregistered || null },
          },
          { metric: "approvals", outcomes: { ...approvals } },
          { metric: "questions", outcomes: { ...questions } },
          { metric: "host_delivery_not_device_display", outcomes: { ...delivery } },
          { metric: "retained_turn_duration_ms", ...currentDurations.snapshot() },
          { metric: "first_text_ms", ...firstText.snapshot() },
          { metric: "user_wait_union_ms", ...userWait.snapshot() },
          { metric: "context_preparation_ms", available: false },
          { metric: "context_compaction_ms", ...compaction.snapshot() },
          { metric: "queue_wait_ms", cancelled: queueCancelled, ...queueWait.snapshot() },
        ],
      };
    },
    read(sequence: number) {
      const entry = ring[(sequence - 1) % limit];
      return entry?.sequence === sequence ? entry : undefined;
    },
    clear() {
      ring.fill(undefined);
      traces.clear();
      pendingQueue.clear();
      retainedOperations = 0;
      operationSalt.fill(0);
    },
  };
}

export type Capture = ReturnType<typeof createCapture>;
