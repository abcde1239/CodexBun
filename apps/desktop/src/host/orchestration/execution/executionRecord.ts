import { readTurnDurationMs } from "@shared/conversation/turnDuration.ts";
import type { RestoredTurn } from "@shared/conversation/conversation.ts";
import type {
  ExecutionItem,
  ExecutionReference,
  ExecutionReferences,
} from "./executionReferences.ts";

type TerminalStatus = Exclude<RestoredTurn["status"], "unknown">;
export type ExecutionOrigin = "desktop" | "desktop-child" | "mobile" | "sidechat";
type OriginFacts = Readonly<{ origin?: ExecutionOrigin; executionOrigin?: ExecutionOrigin }>;

export function readExecutionOrigin(facts: OriginFacts | undefined): ExecutionOrigin {
  return facts?.executionOrigin ?? facts?.origin ?? "desktop";
}

/** Queue requests come from the desktop, even when the running turn came from a phone. */
export function readDesktopQueueOrigin(parent: OriginFacts | undefined): ExecutionOrigin {
  const origin = readExecutionOrigin(parent);
  return origin === "mobile" ? "desktop" : origin;
}

/** Conflicting receipts confirm no outcome and cannot grant continuation. */
export type ExecutionTerminal = TerminalStatus | "conflict";

/** Compare evidence without treating recovered status as a live terminal receipt. */
export function hasExecutionTerminalConflict(...evidence: (ExecutionTerminal | undefined)[]) {
  let observed: TerminalStatus | undefined;
  for (const status of evidence) {
    if (status === undefined) continue;
    if (status === "conflict" || (observed !== undefined && observed !== status)) return true;
    observed = status;
  }
  return false;
}

export type MutableExecutionTerminalFacts = {
  terminal?: ExecutionTerminal;
  durationMs?: number;
};

/** After owner/turn matching, apply the receipt. Return true only when terminal status changes. */
export function observeExecutionTerminal(
  facts: MutableExecutionTerminalFacts,
  evidence: Readonly<{ type: TerminalStatus; durationMs?: number }>,
): boolean {
  if (facts.terminal === "conflict") return false;
  if (facts.terminal !== undefined && facts.terminal !== evidence.type) {
    // Neither receipt authorizes dispatch or continuation when they disagree.
    facts.terminal = "conflict";
    facts.durationMs = undefined;
    return true;
  }
  // A matching duplicate may supply missing timing but cannot replace known timing.
  if (facts.durationMs === undefined) {
    const durationMs = readTurnDurationMs(evidence.durationMs);
    if (durationMs !== undefined) facts.durationMs = durationMs;
  }
  if (facts.terminal !== undefined) return false;
  facts.terminal = evidence.type;
  return true;
}

export type ExecutionLinks = Readonly<{
  queueId?: string;
  editedFromTurnId?: string;
  continuesTurnId?: string;
}>;

type ExecutionFacts = MutableExecutionTerminalFacts & {
  requestId?: string;
  /** Set only after the owning lane confirms the turn/start receipt. */
  turnId?: string;
  firstTextMs?: number;
  links?: ExecutionLinks;
  /** Separately corroborated outcome; never fed to the live turn authority. */
  recoveredTerminal?: TerminalStatus;
};

export type ExecutionRecordSource = Readonly<
  ExecutionFacts &
    OriginFacts & {
      workspace: Readonly<{ path: string }>;
      conversation?: Readonly<{ threadId: string }>;
      references?: ExecutionReferences;
    }
>;

/** A display-only subset of v2 Turn. Turn/start supplies an id, not necessarily a status. */
type ExecutionTurn = Readonly<{
  id: string;
  status?: TerminalStatus;
  durationMs: number | null;
  items: readonly ExecutionItem[];
}>;

type ExecutionMetadata = Readonly<{
  workspacePath: string;
  origin?: ExecutionOrigin;
  requestId?: string;
  links?: ExecutionLinks;
  firstTextMs?: number;
  recoveredTerminal?: TerminalStatus;
  unconfirmed?: "unknown" | "conflict";
  references?: readonly ExecutionReference[];
}>;

/** Neither a complete App Server response nor an execution authority. */
export type TurnExecutionView = Readonly<{
  threadId: string;
  turn: ExecutionTurn;
  host: ExecutionMetadata;
}>;
export type ExecutionRecord =
  | TurnExecutionView
  | Readonly<{
      threadId?: never;
      turn?: never;
      host: ExecutionMetadata;
    }>;

export type LoadedExecutionTarget = Readonly<{
  workspacePath: string;
  threadId: string;
  turnId: string;
}>;

export type ReadLoadedExecution = (target: LoadedExecutionTarget) => ExecutionRecord | undefined;

/** Presentation only: fill timing for an already confirmed, exact receipt. */
export function readExecutionDisplayDuration(
  record: ExecutionRecord | undefined,
  target: LoadedExecutionTarget,
  status: TerminalStatus | "unknown",
): number | undefined {
  if (
    !record?.turn ||
    record.host.workspacePath !== target.workspacePath ||
    record.threadId !== target.threadId ||
    record.turn.id !== target.turnId ||
    record.turn.status !== status
  )
    return;
  return record.turn.durationMs ?? undefined;
}

export function projectExecutionTurn(
  threadId: string,
  id: string,
  facts: Readonly<MutableExecutionTerminalFacts>,
  host: ExecutionMetadata,
  refs?: ExecutionReferences,
): TurnExecutionView {
  const terminal = hasExecutionTerminalConflict(facts.terminal, host.recoveredTerminal)
    ? "conflict"
    : facts.terminal;
  const status = terminal === "conflict" ? undefined : terminal;
  return {
    threadId,
    turn: {
      id,
      ...(status && { status }),
      durationMs: status ? (readTurnDurationMs(facts.durationMs) ?? null) : null,
      items: refs?.items
        ? Array.from(refs.items.values(), ({ type, id, status }) => ({
            type,
            id,
            ...(status && { status }),
          }))
        : [],
    },
    host: {
      ...host,
      ...(!status && { unconfirmed: terminal === "conflict" ? "conflict" : "unknown" }),
      ...(refs?.host && {
        references: Array.from(refs.host.values(), ({ kind, id, status, itemId }) => ({
          kind,
          id,
          status,
          ...(itemId !== undefined && { itemId }),
        })),
      }),
    },
  };
}

export function readExecutionRecord(source: ExecutionRecordSource): ExecutionRecord {
  const host = {
    origin: readExecutionOrigin(source),
    workspacePath: source.workspace.path,
    requestId: source.requestId,
    firstTextMs: source.firstTextMs,
    ...(source.links && { links: { ...source.links } }),
    ...(source.recoveredTerminal && { recoveredTerminal: source.recoveredTerminal }),
  };
  const threadId = source.conversation?.threadId;
  if (!threadId || !source.turnId) return { host };
  return projectExecutionTurn(threadId, source.turnId, source, host, source.references);
}
