import { executionChildId } from "./executionReferences.ts";
import { commandStatus } from "@codexbun/presentation";
import type {
  ConversationEvent,
  DecideCommandApproval,
} from "@shared/conversation/conversation.ts";
import {
  readDesktopQueueOrigin,
  readExecutionOrigin,
  type ExecutionOrigin,
  type ExecutionTerminal,
} from "./executionRecord.ts";

export type ExecutionObservation = Readonly<{
  kind:
    | "submitted"
    | "accepted"
    | "queued"
    | "dispatched"
    | "context"
    | "compaction"
    | "started"
    | "firstText"
    | "terminal"
    | "tool"
    | "approval"
    | "question"
    | "child"
    | "connection"
    | "wait"
    | "reconciled"
    | "delivery";
  origin: ExecutionOrigin;
  traceKey?: number;
  parentTraceKey?: number;
  attemptRole?: "first" | "retry";
  /** Transient operation correlation input; the collector must not retain the original. */
  operationId?: string;
  /** Host-only token from the exact live queue row, confined to one consent generation. */
  queueCorrelationKey?: number;
  durationMs?: number;
  phase?: "start" | "end";
  outcome?:
    | ExecutionTerminal
    | "unknown"
    | "success"
    | "denied"
    | "cancelled"
    | "rejected"
    | "unregistered";
  operation?: "command" | "file" | "mcp" | "computer" | "question" | "connection" | "other";
}>;
export type ExecutionObserver = (event: ExecutionObservation) => void;
/** The observer identity is stable within one consent generation and changes on re-enable. */
export type ReadExecutionObserver = () => ExecutionObserver | undefined;
type Identity = {
  origin?: ExecutionOrigin;
  executionOrigin?: ExecutionOrigin;
  turnId?: string;
  conversation?: { threadId: string };
};

type BoundTrace = { key: number; emit: ExecutionObserver; children?: Map<string, string> };

// Child thread identities never leave the observed parent. Allocate only for
// actual delegations, and emit an evidence gap rather than reuse a full slot.
function childSlot(trace: BoundTrace, raw: string) {
  if (!raw || raw.length > 512 || !raw.trim()) return;
  const id = executionChildId(raw);
  const children = (trace.children ??= new Map<string, string>());
  const known = children.get(id);
  if (known) return known;
  if (children.size >= 128) return;
  const slot = String(children.size + 1);
  children.set(id, slot);
  return slot;
}
let nextTraceKey = 0;
let traces: WeakMap<object, BoundTrace> | undefined;

function boundTrace(facts: Identity, emit: ExecutionObserver, submitted = false) {
  const prior = traces?.get(facts);
  if (prior) return prior.emit === emit ? prior : undefined;
  if (!submitted) return;
  // Only a new submission can bind. Neither an in-flight read nor a late live
  // event may attach an older submission to a newly enabled generation.
  const trace = { key: ++nextTraceKey, emit };
  (traces ??= new WeakMap()).set(facts, trace);
  return trace;
}

function observer(read: ReadExecutionObserver | undefined) {
  try {
    return read?.();
  } catch {
    // Optional diagnostics must not affect execution or event delivery.
  }
}

export function emitExecutionObservation(
  read: ReadExecutionObserver | undefined,
  facts: Identity,
  kind: ExecutionObservation["kind"],
  durationMs?: number,
  outcome?: ExecutionObservation["outcome"],
  onExecutionTrace?: (traceKey: number) => void,
) {
  const emit = observer(read);
  if (!emit) return;
  try {
    const trace = boundTrace(facts, emit, kind === "submitted");
    if (!trace) return;
    emit({ kind, origin: readExecutionOrigin(facts), traceKey: trace.key, durationMs, outcome });
    onExecutionTrace?.(trace.key);
  } catch {
    // Isolate notifications even if a collector is unavailable or misconfigured.
  }
}

// Bind a fresh mobile delivery only to the exact object passed to submitMessage.
// Never look it up by an externally supplied request ID or attach it to replay.
type TraceCallback = (traceKey: number) => void;
let mobileTraces: WeakMap<object, TraceCallback> | undefined;
export function registerMobileExecutionTrace(input: object, callback: TraceCallback) {
  (mobileTraces ??= new WeakMap()).set(input, callback);
}
export function takeMobileExecutionTrace(input: object) {
  const callback = mobileTraces?.get(input);
  if (callback) mobileTraces?.delete(input);
  return callback;
}

// Only live rows have an observed enqueue. Edits/reorders retain row identity;
// recovery from disk must not inherit an old trace just because its ID matches.
type QueueTrace = {
  key: number;
  parentTraceKey: number;
  origin: ExecutionOrigin;
  emit: ExecutionObserver;
};
let nextQueueKey = 0;
// A weak tombstone prevents replaying a consumed row without retaining its observer.
let queueTraces: WeakMap<object, QueueTrace | null> | undefined;
export function observeExecutionQueue(
  read: ReadExecutionObserver | undefined,
  action: "queued" | "cancelled" | "dispatched",
  row: object,
  facts: Identity | undefined,
) {
  const previous = queueTraces?.get(row);
  if (action === "queued" && previous !== undefined) return;
  if (action !== "queued" && previous) queueTraces?.set(row, null);
  const emit = observer(read);
  if (!emit) return;
  try {
    let link = previous?.emit === emit ? previous : undefined;
    const trace = facts && boundTrace(facts, emit);
    if (action === "queued" && trace) {
      link = {
        key: ++nextQueueKey,
        parentTraceKey: trace.key,
        origin: readDesktopQueueOrigin(facts),
        emit,
      };
      (queueTraces ??= new WeakMap()).set(row, link);
    }
    if (action === "dispatched" ? !trace : !link) return;
    emit({
      kind: action === "dispatched" ? "dispatched" : "queued",
      origin: link?.origin ?? readExecutionOrigin(facts),
      traceKey: action === "dispatched" ? trace?.key : undefined,
      parentTraceKey: link?.parentTraceKey,
      queueCorrelationKey: link?.key,
      outcome: action === "cancelled" ? "cancelled" : undefined,
    });
  } catch {
    // Queue writes succeeded regardless of diagnostic delivery.
  }
}

// File decisions can synchronously close inside decide(); command decisions
// resolve asynchronously. Only a successful business return confirms the user's
// answer. A decision is not evidence that the command ran or the edit succeeded.
type Choice = {
  key: string;
  emit: ExecutionObserver;
  closed?: boolean;
  outcome?: "denied" | "success";
};
let pendingFiles: WeakMap<object, Choice> | undefined;
let pendingCommands: WeakMap<object, Choice> | undefined;
export function beginApprovalChoice(
  read: ReadExecutionObserver | undefined,
  facts: Identity,
  answer: DecideCommandApproval,
  operation: "command" | "file",
) {
  const emit = observer(read);
  if (!emit || facts.turnId !== answer.turnId || facts.conversation?.threadId !== answer.threadId)
    return;
  const trace = boundTrace(facts, emit);
  if (!trace) return;
  const pending =
    operation === "file" ? (pendingFiles ??= new WeakMap()) : (pendingCommands ??= new WeakMap());
  const choice: Choice = { key: answer.approvalKey, emit };
  const previous = pending.get(facts);
  pending.set(facts, choice);
  return (answered: boolean) => {
    if (pending.get(facts) !== choice) return;
    if (answered) choice.outcome = answer.decision === "decline" ? "denied" : "success";
    if (!choice.closed && answered && operation === "command") return;
    if (previous && !answered) pending.set(facts, previous);
    else pending.delete(facts);
    if (!choice.closed) return;
    try {
      emit({
        kind: "approval",
        phase: "end",
        origin: readExecutionOrigin(facts),
        traceKey: trace.key,
        operation,
        operationId: choice.key,
        outcome: choice.outcome,
      });
    } catch {
      // Do not affect a successful reply or mask the original business failure.
    }
  };
}

export function observeExecutionActivity(
  read: ReadExecutionObserver | undefined,
  facts: Identity,
  event: ConversationEvent,
) {
  if (
    !read ||
    !("turnId" in event) ||
    facts.turnId !== event.turnId ||
    facts.conversation?.threadId !== event.threadId
  )
    return;
  if (
    event.type === "delta" ||
    event.type === "message" ||
    event.type === "commandOutputDelta" ||
    event.type === "planDelta" ||
    (event.type === "toolDetail" && event.delta)
  )
    return;
  const emit = observer(read);
  if (!emit) return;
  let kind: ExecutionObservation["kind"];
  let operation: ExecutionObservation["operation"];
  let operationId: string | undefined;
  let phase: ExecutionObservation["phase"];
  let outcome: ExecutionObservation["outcome"];
  switch (event.type) {
    case "connection":
      kind = "connection";
      break;
    case "childThreadsCreated":
    case "subAgentCompleted":
      kind = "child";
      break;
    case "collabActivity":
      kind = event.tool === "wait" ? "wait" : "tool";
      operation = "other";
      operationId = event.itemId;
      phase = event.stage === "started" ? "start" : "end";
      outcome = event.status === "inProgress" ? undefined : event.status;
      break;
    case "commandStarted":
    case "commandCompleted":
      kind = "tool";
      operation = "command";
      operationId = event.itemId;
      phase = event.type === "commandStarted" ? "start" : "end";
      break;
    case "mcpToolCall":
      kind = "tool";
      operation = "mcp";
      operationId = event.itemId;
      phase = event.stage === "started" ? "start" : "end";
      outcome = event.status === "inProgress" ? undefined : event.status;
      break;
    case "fileChange":
      if (event.stage === "updated") return;
      kind = "tool";
      operation = "file";
      operationId = event.itemId;
      phase = event.stage === "started" ? "start" : "end";
      outcome =
        event.status === "declined"
          ? "denied"
          : event.status === "inProgress"
            ? undefined
            : event.status;
      break;
    case "toolDetail":
      if (event.toolType !== "dynamicToolCall" && !event.computerTool) return;
      kind = "tool";
      operation = event.computerTool ? "computer" : "other";
      operationId = event.itemId;
      phase = event.status === "inProgress" ? "start" : "end";
      // The same dynamic item can fail before invocation (registration, payload or consent).
      // Keep the end of the item, but do not report an execution failure from this evidence.
      outcome =
        event.status === "completed" ? "completed" : phase === "end" ? "unknown" : undefined;
      break;
    case "commandApprovalRequested":
    case "commandApprovalClosed":
    case "fileApprovalRequested":
    case "fileApprovalClosed":
      kind = "approval";
      operationId = event.approvalKey;
      if (event.type === "commandApprovalRequested" || event.type === "commandApprovalClosed") {
        operation =
          "computerApproval" in event || "computerApprovalReceipt" in event
            ? "computer"
            : "command";
        phase = event.type === "commandApprovalRequested" ? "start" : "end";
        if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt)
          outcome = event.computerApprovalReceipt.decision === "approved" ? "success" : "denied";
      } else {
        operation = "file";
        phase = event.type === "fileApprovalRequested" ? "start" : "end";
      }
      break;
    case "planQuestionRequested":
    case "planQuestionClosed":
      kind = "question";
      operation = "question";
      operationId = event.questionKey;
      phase = event.type === "planQuestionRequested" ? "start" : "end";
      if (event.type === "planQuestionClosed" && event.answered?.itemId === event.itemId)
        outcome = "success";
      break;
    case "contextCompaction":
      kind = "compaction";
      operationId = event.itemId;
      phase = event.status === "running" ? "start" : "end";
      outcome = event.status === "running" ? undefined : event.status;
      break;
    default:
      return;
  }
  const trace = boundTrace(facts, emit);
  if (!trace) return;
  if (kind === "approval" && phase === "end") {
    const pending = operation === "file" ? pendingFiles : pendingCommands;
    const choice = pending?.get(facts);
    if (choice && choice.key === operationId) {
      if (choice.emit === emit && operation !== "computer" && !choice.outcome) {
        choice.closed = true;
        return;
      }
      pending?.delete(facts);
      if (choice.emit === emit && operation !== "computer") outcome = choice.outcome;
    }
  }
  try {
    // A child receipt belongs only to this parent turn. It is not a tool result
    // or evidence that the child achieved its goal. Bound work per notification.
    if (event.type === "childThreadsCreated" || event.type === "subAgentCompleted") {
      const origin = readExecutionOrigin(facts);
      if (event.type === "subAgentCompleted") {
        emit({
          kind: "child",
          origin,
          traceKey: trace.key,
          phase: "end",
          operationId: childSlot(trace, event.childThreadId),
        });
      } else {
        const ids = event.childThreadIds;
        const limit = 32;
        for (let i = 0; i < Math.min(ids.length, limit); i++) {
          emit({
            kind: "child",
            origin,
            traceKey: trace.key,
            phase: "start",
            operationId: childSlot(trace, ids[i]),
          });
        }
        // A missing identity marks truncated evidence without inventing a child.
        if (ids.length > limit) emit({ kind: "child", origin, traceKey: trace.key });
      }
      return;
    }
    // Inspect command output only after confirming consent and this generation's trace.
    if (event.type === "commandCompleted") {
      const exitCode = Number.isInteger(event.exitCode) ? event.exitCode : null;
      const status = commandStatus(
        { status: event.status, exitCode, output: event.aggregatedOutput ?? "", final: true },
        false,
      );
      // Provisioning rejected the launch. A completion without an exit code is
      // not proof of success; an explicit failure is still failure evidence.
      if (status === "notStarted") outcome = "rejected";
      else if (status === "declined") outcome = "denied";
      else if (status === "failed") outcome = "failed";
      else outcome = status === "completed" && exitCode === 0 ? "completed" : "unknown";
    }
    emit({
      kind,
      origin: readExecutionOrigin(facts),
      traceKey: trace.key,
      operationId,
      operation,
      phase,
      outcome,
    });
  } catch {
    // Diagnostics are best-effort and separate from the business projection.
  }
}
