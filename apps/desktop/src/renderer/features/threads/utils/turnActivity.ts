import { isComputerToolName } from "@shared/computer/computerStepOutcome";
import { commandStatus } from "@codexbun/presentation";
import { groupActivityRuns, type ChatItem } from "../utils/timelineItems";
import type { ChatState } from "../state/chatState";

type Turn = ChatState["turns"][number];
type Reply = Extract<ChatItem, { kind: "reply" }>;

// Both the transcript and its footer read the same immutable completed turn.
// Weak keys let route eviction release the projection without a second history cache.
const settled = new WeakMap<Turn, { replies: Reply[]; rows: ReturnType<typeof groupRows> }>();
function projectTurn(turn: Turn) {
  const cached = settled.get(turn);
  if (cached) return cached;
  const replies = selectReplies(turn);
  const result = { replies, rows: groupRows(turn, replies) };
  if (turn.status === "completed") settled.set(turn, result);
  return result;
}

export function completedReplies(turn: Turn) {
  return turn.status === "completed" ? projectTurn(turn).replies : [];
}

function selectReplies(turn: Turn): Reply[] {
  if (turn.status !== "completed") return [];
  const replies = turn.items.filter(
    (item): item is Reply =>
      item.kind === "reply" &&
      !item.plan &&
      !!item.text.trim() &&
      (item.final || item.phase === undefined),
  );
  const explicit = replies.filter((item) => item.phase === "final_answer");
  if (explicit.length) return explicit;
  return replies.filter((item) => item.phase === undefined);
}

export type SearchItem = Extract<ChatItem, { kind: "toolDetail" }>;
type SearchGroup = { kind: "webSearchGroup"; itemId: string; items: SearchItem[] };
export type ComputerStepItem = Extract<ChatItem, { kind: "toolDetail" }>;
type ComputerStepGroup = { kind: "computerStepGroup"; itemId: string; items: ComputerStepItem[] };

function isComputerStep(item: ChatItem): item is ComputerStepItem {
  return (
    item.kind === "toolDetail" &&
    item.toolType === "dynamicToolCall" &&
    item.computerTool === true &&
    isComputerToolName(item.title)
  );
}

function groupRuns(items: readonly ChatItem[]) {
  const rows: (ReturnType<typeof groupActivityRuns>[number] | ComputerStepGroup)[] = [];
  let others: ChatItem[] = [];
  for (const item of items) {
    if (!isComputerStep(item)) {
      others.push(item);
      continue;
    }
    if (others.length) {
      for (const row of groupActivityRuns(others)) rows.push(row);
      others = [];
    }
    const last = rows.at(-1);
    if (last?.kind === "computerStepGroup") last.items.push(item);
    else rows.push({ kind: "computerStepGroup", itemId: item.itemId, items: [item] });
  }
  for (const row of groupActivityRuns(others)) rows.push(row);
  return rows;
}

function groupSearches(items: ChatItem[], status: Turn["status"], approvals: Set<string>) {
  const rows: (ReturnType<typeof groupRuns>[number] | SearchGroup)[] = [];
  for (const item of groupRuns(items)) {
    if (
      item.kind === "toolDetail" &&
      item.toolType === "webSearch" &&
      !approvals.has(item.itemId) &&
      ((item.final && item.status === "completed") ||
        (status === "pending" && !item.final && item.status === "inProgress"))
    ) {
      const last = rows.at(-1);
      if (last?.kind === "webSearchGroup") last.items.push(item);
      else rows.push({ kind: "webSearchGroup", itemId: item.itemId, items: [item] });
    } else rows.push(item);
  }
  return rows;
}

function* activityWithFollowUps(turn: Turn, approvals: Set<string>) {
  let start = 0;
  const at = (input: NonNullable<Turn["followUps"]>[number]) =>
    Math.min(input.activityIndex ?? turn.items.length, turn.items.length);
  // An input observed from mobile can arrive before a pending local steer ACK.
  for (const input of turn.followUps?.toSorted((a, b) => at(a) - at(b)) ?? []) {
    const end = at(input);
    yield* groupSearches(turn.items.slice(start, end), turn.status, approvals);
    yield { kind: "followUp" as const, itemId: input.id, input };
    start = end;
  }
  yield* groupSearches(start ? turn.items.slice(start) : turn.items, turn.status, approvals);
}

export function turnActivityRows(turn: Turn) {
  return projectTurn(turn).rows;
}

function groupRows(turn: Turn, replies: Reply[]) {
  const trailing = turn.items.at(-1);
  const explicit = replies.find((item) => item.phase === "final_answer");
  // A phase-less ending only justifies folding known tool work. Earlier prose stays in place.
  const final =
    explicit ??
    (trailing?.kind === "reply" && trailing.final && replies.includes(trailing)
      ? trailing
      : undefined);
  const approvals = new Set([
    ...turn.approvals.map((approval) => approval.itemId),
    ...(turn.planQuestions ?? []).map((question) => question.itemId),
  ]);
  let beforeFinal = !turn.recoveryStatus && (!!final || turn.status === "pending");
  let activityIndex = 0;
  return Array.from(activityWithFollowUps(turn, approvals), (item) => {
    const index = activityIndex;
    if (item.kind === "followUp") return { item, index, fold: false, motion: false };
    activityIndex += "items" in item ? item.items.length : 1;
    if (item === final || (item.kind === "reply" && item.phase === "final_answer"))
      beforeFinal = false;
    const eligible = (pending: boolean) => {
      if (!beforeFinal) return false;
      if (item.kind === "webSearchGroup") return true;
      // The computer summary is already a disclosure; keep it accessible after the turn settles.
      if (item.kind === "computerStepGroup") return false;
      return item.kind === "commandGroup"
        ? item.items.every((entry) => {
            if (approvals.has(entry.itemId)) return false;
            if (pending && !entry.final && entry.status === "inProgress") return true;
            return (
              entry.final &&
              (entry.kind === "command" ? routineCommand(entry) : entry.status === "completed")
            );
          })
        : !approvals.has(item.itemId ?? "") &&
            (item.kind === "contextCompaction"
              ? item.status === "completed" || (pending && item.status === "running")
              : item.kind === "collabActivity"
                ? item.tool !== "wait" &&
                  ((item.final && item.status === "completed") ||
                    (pending && !item.final && item.status === "inProgress"))
                : (!!explicit || turn.status === "pending") &&
                  item.kind === "reply" &&
                  item.phase === "commentary" &&
                  !item.plan &&
                  (item.final || pending) &&
                  !!item.text.trim());
    };
    return {
      item,
      index,
      fold: !!final && eligible(false),
      motion: eligible(turn.status === "pending"),
    };
  });
}

function routineCommand(item: Extract<ChatItem, { kind: "command" }>) {
  const status = commandStatus(item, false);
  return status === "completed" || status === "failed";
}

export function turnDuration(turn: Turn) {
  const ms = turn.durationMs;
  return ms !== undefined && Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined;
}

export function foldDuration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return [hours && `${hours}h`, minutes && `${minutes}m`, seconds % 60 && `${seconds % 60}s`]
    .filter(Boolean)
    .join(" ");
}
