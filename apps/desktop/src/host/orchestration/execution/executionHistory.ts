import type {
  RestoredTurn,
  ChildThreadsCreatedEvent,
  ConversationEvent,
} from "@shared/conversation/conversation.ts";

import {
  hasExecutionTerminalConflict,
  observeExecutionTerminal,
  projectExecutionTurn,
  readExecutionDisplayDuration,
  readExecutionRecord,
  type ExecutionRecordSource,
  type MutableExecutionTerminalFacts,
  type TurnExecutionView,
} from "./executionRecord.ts";
import {
  executionChildId,
  mergeExecutionReferences,
  observeExecutionReference,
  type ExecutionReferences,
} from "./executionReferences.ts";

type Completion = Readonly<Extract<ConversationEvent, { type: "subAgentCompleted" }>>;
type ReadCompletion = (spawn: ChildThreadsCreatedEvent) => Completion | undefined;

/** History can prove a turn, not its logical submission identity or origin. */
export function readHistoryExecution(
  workspacePath: string,
  turn: RestoredTurn,
  readHistoryChildCompletion: ReadCompletion,
): TurnExecutionView {
  let refs: ExecutionReferences | undefined;
  let completions: Map<string, Completion> | undefined;
  for (const event of turn.events) {
    if (event.threadId !== turn.threadId || !("turnId" in event) || event.turnId !== turn.turnId)
      continue;
    refs = observeExecutionReference(refs, event);
    if (event.type !== "childThreadsCreated") continue;
    // Only the original V2 spawn carries this passive receipt. Never replay it.
    const completion = readHistoryChildCompletion(event);
    if (!completion) continue;
    const child = executionChildId(completion.childThreadId);
    if (
      completion.threadId === turn.threadId &&
      completion.turnId === turn.turnId &&
      event.childThreadIds.some((id) => executionChildId(id) === child) &&
      refs?.host?.has(`child:${child}`) &&
      !completions?.has(child)
    )
      (completions ??= new Map()).set(child, completion);
  }
  // A passive receipt is attached to the spawn, not its chronological position.
  // Never let it take an id belonging to a visible item later in the page.
  if (completions)
    for (const completion of completions.values())
      refs = observeExecutionReference(refs, completion);
  return projectExecutionTurn(
    turn.threadId,
    turn.turnId,
    {
      terminal: turn.status === "unknown" ? undefined : turn.status,
      durationMs: turn.durationMs,
    },
    { workspacePath },
    refs,
  );
}

function hasTerminalConflict(previous: TurnExecutionView, incoming: TurnExecutionView) {
  return (
    previous.host.unconfirmed === "conflict" ||
    incoming.host.unconfirmed === "conflict" ||
    hasExecutionTerminalConflict(
      previous.turn.status,
      incoming.turn.status,
      previous.host.recoveredTerminal,
      incoming.host.recoveredTerminal,
    )
  );
}

function hasIdentityConflict(previous: TurnExecutionView | undefined, incoming: TurnExecutionView) {
  return (
    previous?.host.requestId !== undefined &&
    incoming.host.requestId !== undefined &&
    previous.host.requestId !== incoming.host.requestId
  );
}

function unlinkedConflict({ threadId, turn, host }: TurnExecutionView): TurnExecutionView {
  return projectExecutionTurn(
    threadId,
    turn.id,
    { terminal: "conflict" },
    { workspacePath: host.workspacePath },
  );
}

function merge(previous: TurnExecutionView, incoming: TurnExecutionView): TurnExecutionView {
  const {
    unconfirmed: _state,
    references: _refs,
    ...identity
  } = previous.host.origin === undefined ? incoming.host : previous.host;
  const facts: MutableExecutionTerminalFacts = hasTerminalConflict(previous, incoming)
    ? { terminal: "conflict" }
    : { terminal: previous.turn.status, durationMs: previous.turn.durationMs ?? undefined };
  if (incoming.turn.status)
    observeExecutionTerminal(facts, {
      type: incoming.turn.status,
      durationMs: incoming.turn.durationMs ?? undefined,
    });
  const recovered = previous.host.recoveredTerminal ?? incoming.host.recoveredTerminal;
  return projectExecutionTurn(
    previous.threadId,
    previous.turn.id,
    facts,
    recovered ? { ...identity, recoveredTerminal: recovered } : identity,
    mergeExecutionReferences(
      previous.turn.items,
      incoming.turn.items,
      previous.host.references,
      incoming.host.references,
    ),
  );
}

type Entry = { view: TurnExecutionView; identityConflict?: true };

/** Bounded, lane-local display cache. Never queried by authorization or dispatch code. */
export function createExecutionHistory(readCompletion: ReadCompletion, limit = 96) {
  const records = new Map<string, Entry>();
  const key = (workspacePath: string, threadId: string, turnId: string) =>
    JSON.stringify([workspacePath, threadId, turnId]);
  function store(record: TurnExecutionView) {
    const id = key(record.host.workspacePath, record.threadId, record.turn.id);
    const old = records.get(id);
    let entry: Entry;
    if (old?.identityConflict) {
      // Unlike history without lineage, this turn has contradictory owners. Never
      // let a replayed or third claim attach a request while this entry is retained.
      entry = old;
    } else if (hasIdentityConflict(old?.view, record)) {
      entry = { identityConflict: true, view: unlinkedConflict(record) };
    } else {
      entry = { view: old ? merge(old.view, record) : record };
    }
    records.delete(id);
    records.set(id, entry);
    if (records.size > limit) records.delete(records.keys().next().value!);
    return entry.view;
  }
  return {
    remember(source: ExecutionRecordSource) {
      if (!source.turnId) return;
      const record = readExecutionRecord(source);
      if (record.turn) store(record);
    },
    read(workspacePath: string, threadId: string, turnId: string, live?: ExecutionRecordSource) {
      const entry = records.get(key(workspacePath, threadId, turnId));
      if (
        !entry?.identityConflict &&
        live?.workspace.path === workspacePath &&
        live.conversation?.threadId === threadId &&
        live.turnId === turnId
      ) {
        const record = readExecutionRecord(live);
        if (!record.turn) return record;
        if (!entry) return record.host.unconfirmed === "conflict" ? store(record) : record;
        if (hasIdentityConflict(entry.view, record)) return store(record);
        if (hasTerminalConflict(entry.view, record)) {
          // Preserve disqualifying evidence for this exact key after disconnect,
          // without copying new live timing, status, or references into history.
          if (entry.view.host.unconfirmed !== "conflict") store(unlinkedConflict(record));
          return projectExecutionTurn(
            threadId,
            turnId,
            { terminal: "conflict" },
            record.host,
            live.references,
          );
        }
        // An active read may detect contradictions but cannot adopt cached status or timing.
        return record;
      }
      return entry?.view;
    },
    invalidate(workspacePath: string, threadId?: string) {
      for (const [id, { view }] of records)
        if (
          view.host.workspacePath === workspacePath &&
          (threadId === undefined || view.threadId === threadId)
        )
          records.delete(id);
    },
    /** Reconcile only the page already read by the existing caller; leave navigation authority untouched. */
    project(workspacePath: string, threadId: string, turns: RestoredTurn[]) {
      let result: RestoredTurn[] | undefined;
      for (let index = 0; index < turns.length; index++) {
        const turn = turns[index];
        if (turn.threadId !== threadId || !turn.turnId || turn.liveReviewRequestId) continue;
        const record = store(readHistoryExecution(workspacePath, turn, readCompletion));
        // Conflicting evidence is not a confirmed display status, even when the
        // reloaded page carries a terminal value and timing of its own.
        if (record.host.unconfirmed === "conflict") {
          if (turn.status !== "unknown" || turn.durationMs !== undefined) {
            const { durationMs: _duration, ...rest } = turn;
            (result ??= turns.slice())[index] = { ...rest, status: "unknown" };
          }
          continue;
        }
        // Otherwise preserve history status and existing timing.
        if (turn.durationMs !== undefined) continue;
        const durationMs = readExecutionDisplayDuration(
          record,
          { workspacePath, threadId, turnId: turn.turnId },
          turn.status,
        );
        if (durationMs === undefined) continue;
        (result ??= turns.slice())[index] = { ...turn, durationMs };
      }
      return result ?? turns;
    },
  };
}
