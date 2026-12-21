import { recordRetry, type RetryHistory } from "@renderer/features/threads/utils/retryHistory";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import { inlineImageLabels } from "@renderer/features/messages/attachmentDisplay";
import { composeResourcePrompt, type ResourceLabel } from "@shared/resources/resourceLabels";
import {
  CONTINUE_PROMPT,
  type AnsweredQuestion,
  type ComputerApprovalClosed,
  type DesktopConversationEvent,
  type InterruptTurn,
  type RestoredTurn,
  type TurnContextUsage,
} from "@shared/conversation/conversation.ts";
import type { TurnOptions, ModelDisplay } from "@shared/composer/composerModel";
import type { ChildThreadRoute, RouteHistory } from "@shared/workspace/workspace";
import type { DetachedReviewUpdate } from "@renderer/services/conversations/detachedReview";
import {
  HistoryItems,
  isItemEvent,
  reconcileItem,
  settleContextCompactions,
  type ChatItem,
} from "../utils/timelineItems";
import { mergeComputerApprovalReceipts } from "../utils/computerApprovalReceipts";
import { mergeAnsweredQuestions } from "../utils/answeredQuestions";

export type PendingApproval = Extract<
  DesktopConversationEvent["event"],
  { type: "fileApprovalRequested" | "commandApprovalRequested" }
>;

type FollowUpInput = {
  id: string;
  prompt: string;
  imageCount: number;
  imageAttachments?: RestoredTurn["imageAttachments"];
  fileAttachments?: RestoredTurn["fileAttachments"];
};
type FollowUp = FollowUpInput & {
  // Reconciliation appends new items and updates existing items in place.
  activityIndex?: number;
  resourceLabels?: ResourceLabel[];
};
export type QueuedDraft = FollowUpInput & {
  references?: ComposerResourceReference[];
  computerTask?: true;
  themeTask?: true;
  origin: InterruptTurn;
  acknowledged?: true;
  abandoned?: boolean;
  recovered?: true;
  persistenceUnconfirmed?: true;
  options?: TurnOptions;
};
export type QueueEdit = { action: "edit"; text: string } | { action: "up" | "down" };

type PendingPlanQuestion = Extract<
  import("@shared/conversation/conversation").PlanQuestionEvent,
  { type: "planQuestionRequested" }
>;

type ChatTurn = {
  historyBefore?: string;
  connection?: import("@shared/conversation/conversation").TurnConnection;
  retryHistory?: RetryHistory;
  interruptedExternally?: boolean;
  computerProgress?: string;
  computerTask?: true;
  themeTask?: true;
  // Local command approvals have a display route even when the task has no engine turn.
  editablePrompt?: true;
  editResend?: true;
  discardedTurnId?: string;
  planQuestions?: PendingPlanQuestion[];
  answeredQuestions?: AnsweredQuestion[];
  computerApprovalReceipts?: ComputerApprovalClosed[];
  queued?: true;
  mobileInput?: true;
  pausedQueueId?: string;
  continueFromTurnId?: string;
  followUps?: FollowUp[];
  approvals: PendingApproval[];
  closedApprovalKeys: string[];
  requestId: string;
  prompt: string;
  resourceLabels?: ResourceLabel[];
  imageCount?: number;
  imageAttachments?: RestoredTurn["imageAttachments"];
  fileAttachments?: RestoredTurn["fileAttachments"];
  childThreadIds?: string[];
  childCompletionId?: string;
  durationMs?: number;
  contextUsage?: TurnContextUsage;
  startedAtMs?: number;
  threadId?: string;
  turnId?: string;
  status: "pending" | RestoredTurn["status"];
  liveReview?: true;
  modelDisplay?: ModelDisplay;
  previousModelDisplay?: ModelDisplay;
  stop?: { status: "requested" } | { status: "failed"; message: string };
  items: ChatItem[];
  error?: string;
  failureKind?: import("@shared/conversation/turnFailureKind").TurnFailureKind;
  recoveryStatus?: import("@shared/conversation/conversation").RecoveryStatus;
  // A submission retains its draft until a real turn starts, even in read-only mode.
  retainedDraftRevision?: number;
  submittedHandles?: string[];
};

type History =
  | { status: "loading"; attempt: number }
  | { status: "failed"; attempt: number; message: string }
  | { status: "ready"; threadId?: string; childRoute?: ChildThreadRoute };
export type ChatState = {
  modelDisplay?: ModelDisplay;
  workspacePath: string;
  routeRevision?: string;
  mobileCursor?: { requestId: string; sequence: number };
  history: History;
  draft: string;
  draftRevision: number;
  resourceReferences?: ComposerResourceReference[];
  continuationError?: string;
  editRequest?: EditRequest;
  editFailure?: { text: string; message: string; discardedTurnId?: string };
  turns: ChatTurn[];
  queue: QueuedDraft[];
  detachedReviewUpdate?: DetachedReviewUpdate;
};

type EditRequest = {
  references?: ComposerResourceReference[];
  requestId: string;
  threadId: string;
  turnId: string;
  expectedLastTurnId: string;
  originalText: string;
  text: string;
  rolledBack?: true;
};

// Local computer tasks and failed pre-start submissions have no engine rollback ID.
export function lastEngineTurn(turns: ChatTurn[]) {
  return turns.findLast(
    (turn) => !!turn.turnId || (!turn.computerTask && turn.status !== "failed"),
  );
}

export function isEditablePrompt(turn: ChatTurn, threadId: string) {
  return (
    turn.editablePrompt === true &&
    turn.threadId === threadId &&
    Boolean(turn.turnId && turn.prompt.trim()) &&
    turn.status !== "pending" &&
    turn.status !== "unknown" &&
    !turn.recoveryStatus &&
    !turn.continueFromTurnId &&
    !turn.followUps?.length &&
    !turn.imageCount &&
    !turn.fileAttachments?.length &&
    !turn.resourceLabels?.length
  );
}

export function initialChatState(workspacePath: string): ChatState {
  return {
    workspacePath,
    history: { status: "loading", attempt: 0 },
    draft: "",
    draftRevision: 0,
    turns: [],
    queue: [],
  };
}

function mergeChildIds(existing: string[] | undefined, added: string[]) {
  return [...new Set([...(existing ?? []), ...added])];
}

function hydrateTurn({
  historyBefore,
  threadId,
  turnId,
  prompt,
  resourceLabels,
  imageCount,
  imageAttachments,
  fileAttachments,
  promptBreaks,
  promptEventOffsets,
  durationMs,
  status,
  events,
  editablePrompt,
  startedAtMs,
  liveReviewRequestId,
  answeredQuestions,
}: RestoredTurn): ChatTurn {
  // Short turns are common in deep histories; avoid allocating per-family maps for them.
  const indexed = events.length > 4 ? new HistoryItems() : undefined;
  let items = indexed?.items ?? [];
  let childThreadIds: Set<string> | undefined;
  let computerApprovalReceipts: ComputerApprovalClosed[] | undefined;
  const activityIndices: number[] = [];
  for (let eventIndex = 0; eventIndex <= events.length; eventIndex++) {
    while (promptEventOffsets?.[activityIndices.length] === eventIndex)
      activityIndices.push(items.length);
    const event = events[eventIndex];
    if (!event || event.threadId !== threadId || !("turnId" in event) || event.turnId !== turnId)
      continue;
    if (event.type === "childThreadsCreated") {
      childThreadIds ??= new Set();
      for (const id of event.childThreadIds) childThreadIds.add(id);
    } else if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt)
      computerApprovalReceipts = mergeComputerApprovalReceipts(computerApprovalReceipts, [event]);
    else if (isItemEvent(event)) {
      if (indexed) indexed.observe(event);
      else items = reconcileItem(items, event);
    }
  }
  // The first user message omits messageIndex, even when it owns every attachment.
  const breaks =
    promptBreaks?.length &&
    (promptEventOffsets?.length ||
      imageCount ||
      imageAttachments?.length ||
      fileAttachments?.length)
      ? promptBreaks
      : undefined;
  const initialImages = breaks
    ? imageAttachments?.filter(({ messageIndex }) => !messageIndex)
    : imageAttachments;
  const initialFiles = breaks
    ? fileAttachments?.filter(({ messageIndex }) => !messageIndex)
    : fileAttachments;
  function labelsForMessage(start: number, end: number, first = false) {
    return resourceLabels?.flatMap((label) => {
      // Legacy unpositioned labels have no reliable per-message owner.
      if (label.start === undefined) return first ? [label] : [];
      if (label.start < start || label.start + 1 + label.name.length > end) return [];
      return [{ ...label, start: label.start - start }];
    });
  }
  const initialLabels = breaks ? labelsForMessage(0, breaks[0] - 1, true) : resourceLabels;
  const followUps = breaks?.map((start, index) => {
    const next = breaks[index + 1];
    const end = next === undefined ? prompt.length : next - 1;
    const labels = labelsForMessage(start, end);
    const images = imageAttachments?.filter(({ messageIndex }) => messageIndex === index + 1);
    const files = fileAttachments?.filter(({ messageIndex }) => messageIndex === index + 1);
    return {
      id: `${turnId}:${index + 1}`,
      prompt: prompt.slice(start, end),
      ...(activityIndices[index] !== undefined && { activityIndex: activityIndices[index] }),
      ...(labels?.length && { resourceLabels: labels }),
      imageCount: images?.length ?? 0,
      imageAttachments: images,
      fileAttachments: files,
    };
  });
  const initialImageCount = breaks && imageAttachments?.length ? initialImages?.length : imageCount;
  return {
    ...(historyBefore ? { historyBefore } : {}),
    requestId: liveReviewRequestId ?? JSON.stringify([threadId, turnId]),
    ...(liveReviewRequestId && status === "unknown" ? { liveReview: true } : {}),
    threadId,
    turnId,
    prompt: breaks ? prompt.slice(0, breaks[0] - 1) : prompt,
    ...(editablePrompt === true ? { editablePrompt } : {}),
    ...(validStartTime(startedAtMs) ? { startedAtMs } : {}),
    ...(initialLabels?.length ? { resourceLabels: initialLabels } : {}),
    ...(initialImageCount ? { imageCount: initialImageCount } : {}),
    ...(initialImages?.length ? { imageAttachments: initialImages } : {}),
    ...(initialFiles?.length ? { fileAttachments: initialFiles } : {}),
    ...(followUps?.length ? { followUps } : {}),
    ...(childThreadIds?.size ? { childThreadIds: [...childThreadIds] } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    status,
    items: settleContextCompactions(items),
    answeredQuestions: mergeAnsweredQuestions(undefined, answeredQuestions),
    ...(computerApprovalReceipts?.length && { computerApprovalReceipts }),
    approvals: [],
    closedApprovalKeys: [],
  };
}

function applyDetachedReviewUpdate(turn: ChatTurn, update: DetachedReviewUpdate) {
  const snapshot = update.turn;
  if (
    !turn.liveReview ||
    turn.requestId !== snapshot.liveReviewRequestId ||
    turn.threadId !== snapshot.threadId ||
    turn.turnId !== snapshot.turnId
  )
    return turn;
  return {
    ...hydrateTurn(snapshot),
    liveReview: update.live ? (true as const) : undefined,
    error: update.error,
  };
}

function validStartTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;
}
// A successful history read proves neither delivery nor non-delivery of a send
// without an ACK. Keep its local notice separate; never match by prompt or tail.
function mergeRecoveryNotices(history: ChatTurn[], previous: ChatTurn[], threadId?: string) {
  for (const local of previous) {
    if (!local.recoveryStatus || !threadId || local.threadId !== threadId) continue;
    const index =
      local.turnId && local.threadId
        ? history.findIndex((t) => t.threadId === local.threadId && t.turnId === local.turnId)
        : -1;
    if (index < 0) history.push(local);
    else if (history[index]!.status === "unknown" && local.recoveryStatus !== "running") {
      const row = history[index]!;
      history[index] = {
        ...row,
        // An unresolved read is still the same local recovery attempt.
        requestId: local.requestId,
        status: local.status,
        recoveryStatus: local.recoveryStatus,
        error: local.error,
      };
    } else if (history[index]!.status === "interrupted") {
      // History confirms an outcome, not permission to continue an abandoned transport.
      history[index] = {
        ...history[index]!,
        recoveryStatus: "interrupted",
        error: "记录显示原回合已中断。中断不会撤销已执行的操作。",
      };
    }
  }
  return history;
}

export type ChatAction =
  | {
      type: "prependHistory";
      workspacePath: string;
      threadId: string;
      before: string;
      turns: RestoredTurn[];
    }
  | { type: "retryHistory" }
  | { type: "refreshOutcome" }
  | { type: "routeHistory"; value: RouteHistory }
  | { type: "invalidateRouteHistory" }
  | {
      type: "historyLoaded";
      threadId?: string;
      childRoute?: ChildThreadRoute;
      modelDisplay?: ModelDisplay;
      workspacePath: string;
      attempt: number;
      turns: readonly RestoredTurn[];
    }
  | { type: "historyFailed"; workspacePath: string; attempt: number; message: string }
  | { type: "edit"; text: string }
  | { type: "restoreDraft"; text: string; resourceReferences?: ComposerResourceReference[] }
  | { type: "editReferences"; references: ComposerResourceReference[] }
  | {
      type: "submit";
      computerUse?: true;
      themeTask?: true;
      replaceFailedRequest?: string;
      images?: string[];
      imageNames?: string[];
      fileAttachments?: RestoredTurn["fileAttachments"];
      requestId: string;
      imageCount?: number;
      threadId?: string;
      references?: ComposerResourceReference[];
      promptOverride?: string;
    }
  | { type: "submitEdit"; edit: EditRequest }
  | { type: "dismissEditFailure" }
  | { type: "continue"; requestId: string; target: InterruptTurn }
  | { type: "queueDraft"; entry: QueuedDraft }
  | { type: "restoreQueuedDrafts"; threadId: string; entries: readonly QueuedDraft[] }
  | { type: "removeQueuedDraft"; id: string }
  | ({ type: "updateQueuedDraft"; id: string; origin: InterruptTurn } & (
      | { action: "edit"; text: string; previousText: string }
      | { action: "up" | "down"; neighborId: string }
    ))
  | { type: "submitPausedDraft"; id: string; requestId: string; threadId: string }
  | {
      type: "acceptInput";
      revision: number;
      steer?: { target: InterruptTurn; input: FollowUpInput; activityIndex?: number };
      queueAck?: { id: string; origin: InterruptTurn };
    }
  | { type: "requestStop"; target: InterruptTurn }
  | { type: "stopFailed"; target: InterruptTurn; message: string }
  | { type: "receive"; message: DesktopConversationEvent }
  | { type: "detachedReviewUpdate"; update: DetachedReviewUpdate };

export function activeTurnTarget(state: ChatState): InterruptTurn | undefined {
  return lastTurnTarget(state, "pending");
}

export function interruptedTurnTarget(state: ChatState): InterruptTurn | undefined {
  return lastTurnTarget(state, "interrupted");
}

function lastTurnTarget(
  state: ChatState,
  status: "pending" | "interrupted",
): InterruptTurn | undefined {
  const turn = state.turns.at(-1);
  if (turn?.recoveryStatus || turn?.status !== status || !turn.threadId || !turn.turnId) return;
  return {
    workspacePath: state.workspacePath,
    requestId: turn.requestId,
    threadId: turn.threadId,
    turnId: turn.turnId,
  };
}

function matchesTurn(state: ChatState, turn: ChatTurn | undefined, target: InterruptTurn) {
  return (
    target.workspacePath === state.workspacePath &&
    turn?.requestId === target.requestId &&
    turn.threadId === target.threadId &&
    turn.turnId === target.turnId
  );
}

function sameTarget(left: InterruptTurn, right: InterruptTurn) {
  return (
    left.workspacePath === right.workspacePath &&
    left.requestId === right.requestId &&
    left.threadId === right.threadId &&
    left.turnId === right.turnId
  );
}

export function queuedDraftNeighbor(
  queue: readonly QueuedDraft[],
  entry: QueuedDraft,
  direction: "up" | "down",
) {
  if (!entry.acknowledged || entry.abandoned) return;
  const live = queue.filter(
    (row) =>
      !row.abandoned &&
      row.origin.workspacePath === entry.origin.workspacePath &&
      row.origin.threadId === entry.origin.threadId,
  );
  const index = live.findIndex((row) => row.id === entry.id);
  if (index < 0) return;
  const neighbor = live[index + (direction === "up" ? -1 : 1)];
  if (neighbor?.acknowledged) return neighbor;
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  const message = action.type === "receive" ? action.message : undefined;
  const sequence = message?.mobileSequence;
  if (
    message &&
    sequence !== undefined &&
    state.mobileCursor?.requestId === message.requestId &&
    state.mobileCursor.sequence >= sequence
  )
    return state;
  let next = reduceChatState(state, action);
  if (next !== state && message && sequence !== undefined)
    next = { ...next, mobileCursor: { requestId: message.requestId, sequence } };
  return action.type !== "routeHistory" && next.turns !== state.turns && next.routeRevision
    ? { ...next, routeRevision: undefined }
    : next;
}

function reduceChatState(state: ChatState, action: ChatAction): ChatState {
  const { history } = state;
  if (action.type === "prependHistory") {
    if (
      history.status !== "ready" ||
      state.workspacePath !== action.workspacePath ||
      state.turns[0]?.threadId !== action.threadId ||
      state.turns[0]?.historyBefore !== action.before ||
      action.turns.some((t) => t.threadId !== action.threadId)
    )
      return state;
    const seen = new Set(state.turns.map((t) => t.turnId));
    const earlier = action.turns.filter((t) => !seen.has(t.turnId)).map(hydrateTurn);
    const [first, ...rest] = state.turns;
    const next = action.turns[0]?.historyBefore;
    if (earlier.length) earlier[0] = { ...earlier[0], historyBefore: next };
    return {
      ...state,
      turns: [...earlier, { ...first, historyBefore: earlier.length ? undefined : next }, ...rest],
    };
  }
  if (action.type === "detachedReviewUpdate") {
    const { update } = action;
    if (history.status === "loading") return { ...state, detachedReviewUpdate: update };
    if (history.status !== "ready" || history.threadId !== update.turn.threadId) return state;
    const last = state.turns.at(-1);
    if (!last) return state;
    const turn = applyDetachedReviewUpdate(last, update);
    return turn === last ? state : { ...state, turns: [...state.turns.slice(0, -1), turn] };
  }
  if (action.type === "dismissEditFailure") return { ...state, editFailure: undefined };
  if (action.type === "submitEdit") {
    const { edit } = action;
    const target = state.turns.find((turn) => turn.turnId === edit.turnId);
    if (
      history.status !== "ready" ||
      (history.threadId && history.threadId !== edit.threadId) ||
      state.editRequest ||
      state.queue.length ||
      !target ||
      !isEditablePrompt(target, edit.threadId) ||
      target.prompt !== edit.originalText ||
      lastEngineTurn(state.turns)?.turnId !== edit.expectedLastTurnId ||
      state.turns.some(
        (turn) => turn.status === "pending" || turn.status === "unknown" || turn.recoveryStatus,
      )
    )
      return state;
    return { ...state, editRequest: edit, editFailure: undefined, continuationError: undefined };
  }
  if (action.type === "refreshOutcome") {
    const last = state.turns.at(-1);
    if (
      history.status !== "ready" ||
      !last?.threadId ||
      !(last.recoveryStatus || last.status === "unknown")
    )
      return state;
    return { ...state, history: { status: "loading", attempt: 1 } };
  }
  if (action.type === "routeHistory") {
    const { threadId, turns, modelDisplay, revision, childRoute } = action.value;
    if (
      history.status === "ready" &&
      history.threadId === threadId &&
      state.routeRevision === revision
    )
      return state;
    if (state.editRequest || state.turns.some((turn) => turn.status === "pending")) return state;
    return reduceChatState(
      { ...state, routeRevision: revision, history: { status: "loading", attempt: 0 } },
      {
        type: "historyLoaded",
        workspacePath: state.workspacePath,
        attempt: 0,
        threadId,
        childRoute,
        turns,
        modelDisplay,
      },
    );
  }
  if (action.type === "invalidateRouteHistory") {
    if (
      state.editRequest ||
      state.queue.length ||
      history.status === "loading" ||
      state.turns.some((turn) => turn.status === "pending" || turn.liveReview)
    )
      return state;
    return {
      ...state,
      routeRevision: undefined,
      turns: [],
      history: {
        status: "loading",
        attempt: history.status === "failed" ? history.attempt + 1 : 0,
      },
    };
  }
  if (action.type === "retryHistory") {
    if (history.status !== "failed") return state;
    return { ...state, history: { status: "loading", attempt: history.attempt + 1 } };
  }
  if (action.type === "historyLoaded" || action.type === "historyFailed") {
    if (
      history.status !== "loading" ||
      action.attempt !== history.attempt ||
      action.workspacePath !== state.workspacePath
    )
      return state;
    if (action.type === "historyFailed")
      return {
        ...state,
        history: { status: "failed", attempt: action.attempt, message: action.message },
      };
    const threadId = action.threadId ?? action.turns.at(-1)?.threadId;
    if (
      state.editFailure?.discardedTurnId &&
      action.turns.some((turn) => turn.turnId === state.editFailure?.discardedTurnId)
    )
      return {
        ...state,
        history: {
          status: "failed",
          attempt: history.attempt,
          message: "返回的记录仍包含已回滚的回合。",
        },
      };
    const reviewUpdate = state.detachedReviewUpdate;
    // A same-route history refresh can keep live metadata in memory, but cannot supply it.
    const confirmedTurns = new Map(
      state.turns
        .filter((turn) => turn.threadId === threadId && turn.turnId)
        .map((turn) => [turn.turnId, turn]),
    );
    const turns = action.turns.map((turn) => {
      const hydrated = hydrateTurn(turn);
      const live = turn.threadId === threadId ? confirmedTurns.get(turn.turnId) : undefined;
      if (live?.modelDisplay) {
        hydrated.modelDisplay = live.modelDisplay;
        hydrated.previousModelDisplay = live.previousModelDisplay;
      }
      if (live?.contextUsage && (turn.status === "completed" || turn.status === "interrupted"))
        hydrated.contextUsage = live.contextUsage;
      return reviewUpdate ? applyDetachedReviewUpdate(hydrated, reviewUpdate) : hydrated;
    });
    return {
      ...state,
      history: {
        status: "ready",
        ...(threadId ? { threadId } : {}),
        ...(threadId && action.childRoute && { childRoute: action.childRoute }),
      },
      modelDisplay: action.modelDisplay,
      detachedReviewUpdate: undefined,
      mobileCursor: undefined,
      turns: mergeRecoveryNotices(turns, state.turns, threadId),
    };
  }
  if (action.type === "editReferences") {
    if (history.status !== "ready" || state.turns.at(-1)?.status === "pending") return state;
    return {
      ...state,
      resourceReferences: action.references,
      draftRevision: state.draftRevision + 1,
    };
  }
  if (action.type === "edit" || action.type === "restoreDraft") {
    const submitted = state.turns.at(-1);
    const startsNewDraft =
      submitted?.status === "pending" && submitted.retainedDraftRevision === state.draftRevision;
    return {
      ...state,
      draft: action.text,
      resourceReferences:
        action.type === "restoreDraft"
          ? action.resourceReferences
          : startsNewDraft
            ? undefined
            : state.resourceReferences,
      draftRevision: state.draftRevision + 1,
    };
  }
  if (history.status !== "ready") return state;
  const current = state.turns.at(-1);
  if (action.type === "restoreQueuedDrafts") {
    if (history.threadId && history.threadId !== action.threadId) return state;
    const ids = new Set(state.queue.map(({ id }) => id));
    const restored: QueuedDraft[] = [];
    for (const entry of action.entries) {
      if (
        ids.has(entry.id) ||
        !entry.recovered ||
        !entry.abandoned ||
        entry.origin.workspacePath !== state.workspacePath ||
        entry.origin.threadId !== action.threadId
      )
        continue;
      ids.add(entry.id);
      restored.push(entry);
    }
    return restored.length ? { ...state, queue: [...state.queue, ...restored] } : state;
  }
  if (action.type === "queueDraft") {
    if (
      !matchesTurn(state, current, action.entry.origin) ||
      state.queue.some(({ id }) => id === action.entry.id)
    )
      return state;
    return { ...state, queue: [...state.queue, action.entry] };
  }
  if (action.type === "removeQueuedDraft") {
    if (current?.status === "pending" && current.pausedQueueId === action.id) return state;
    const queue = state.queue.filter(({ id }) => id !== action.id);
    return queue.length === state.queue.length ? state : { ...state, queue };
  }
  if (action.type === "updateQueuedDraft") {
    const entry = state.queue.find(({ id }) => id === action.id);
    if (!entry?.acknowledged || entry.abandoned || !sameTarget(entry.origin, action.origin))
      return state;
    if (action.action === "edit") {
      if (
        entry.prompt !== action.previousText ||
        (!action.text.trim() && !entry.imageCount && !entry.fileAttachments?.length)
      )
        return state;
      return {
        ...state,
        queue: state.queue.map((row) =>
          row.id === entry.id
            ? {
                ...row,
                prompt: action.text,
                references: undefined,
                computerTask: undefined,
                themeTask: undefined,
              }
            : row,
        ),
      };
    }
    const neighbor = queuedDraftNeighbor(state.queue, entry, action.action);
    if (!neighbor || neighbor.id !== action.neighborId) return state;
    return {
      ...state,
      queue: state.queue.map((row) =>
        row.id === entry.id ? neighbor : row.id === neighbor.id ? entry : row,
      ),
    };
  }
  if (action.type === "acceptInput") {
    let turns = state.turns;
    const steer = action.steer;
    if (steer) {
      const turn = turns.find((candidate) => matchesTurn(state, candidate, steer.target));
      if (!turn || turn.followUps?.some(({ id }) => id === steer.input.id)) return state;
      turns = turns.map((candidate) =>
        candidate === turn
          ? {
              ...candidate,
              followUps: [
                ...(candidate.followUps ?? []),
                { ...steer.input, activityIndex: steer.activityIndex ?? candidate.items.length },
              ],
            }
          : candidate,
      );
    }
    const ack = action.queueAck;
    const queue = ack
      ? state.queue.map((entry) =>
          entry.id === ack.id &&
          !entry.abandoned &&
          !entry.acknowledged &&
          sameTarget(entry.origin, ack.origin)
            ? { ...entry, acknowledged: true as const }
            : entry,
        )
      : state.queue;
    return {
      ...state,
      turns,
      queue,
      draft: state.draftRevision === action.revision ? "" : state.draft,
      resourceReferences:
        state.draftRevision === action.revision ? undefined : state.resourceReferences,
    };
  }
  if (action.type === "submitPausedDraft") {
    const entry = state.queue.find(({ id }) => id === action.id);
    const threadId = state.turns.findLast((turn) => turn.threadId)?.threadId;
    if (
      !entry?.abandoned ||
      entry.origin.workspacePath !== state.workspacePath ||
      entry.origin.threadId !== action.threadId ||
      (threadId !== action.threadId && !(entry.recovered && threadId === undefined)) ||
      (!entry.prompt.trim() && !entry.imageCount && !entry.fileAttachments?.length) ||
      current?.status === "pending" ||
      state.queue.some((row) => !row.abandoned) ||
      state.turns.some(({ requestId }) => requestId === action.requestId)
    )
      return state;
    return {
      ...state,
      turns: [
        ...state.turns,
        {
          requestId: action.requestId,
          threadId: action.threadId,
          pausedQueueId: entry.id,
          prompt: entry.prompt,
          imageCount: entry.imageCount,
          ...(entry.imageAttachments?.length ? { imageAttachments: entry.imageAttachments } : {}),
          ...(entry.fileAttachments?.length ? { fileAttachments: entry.fileAttachments } : {}),
          status: "pending",
          items: [],
          approvals: [],
          closedApprovalKeys: [],
        },
      ],
    };
  }
  if (action.type === "continue") {
    if (
      current?.status !== "interrupted" ||
      !matchesTurn(state, current, action.target) ||
      state.queue.some((entry) => !entry.abandoned)
    )
      return state;
    return {
      ...state,
      continuationError: undefined,
      turns: [
        ...state.turns,
        {
          requestId: action.requestId,
          threadId: action.target.threadId,
          continueFromTurnId: action.target.turnId,
          prompt: CONTINUE_PROMPT,
          status: "pending",
          items: [],
          approvals: [],
          closedApprovalKeys: [],
        },
      ],
    };
  }
  if (action.type === "submit") {
    const replacing = action.replaceFailedRequest !== undefined;
    if (
      replacing &&
      (current?.requestId !== action.replaceFailedRequest ||
        current?.status !== "failed" ||
        current.turnId)
    )
      return state;
    const draft = action.promptOverride ?? state.draft;
    if (
      (!draft.trim() && !action.imageCount && !action.fileAttachments?.length) ||
      current?.status === "pending" ||
      state.queue.some((entry) => !entry.abandoned)
    )
      return state;
    const references = action.references ?? state.resourceReferences ?? [];
    const prompt = composeResourcePrompt(draft, references);
    const ordered = [...references].sort((a, b) => (a.draftOffset ?? 0) - (b.draftOffset ?? 0));
    return {
      ...state,
      continuationError: undefined,
      turns: [
        ...(replacing ? state.turns.slice(0, -1) : state.turns),
        {
          requestId: action.requestId,
          prompt: prompt.text,
          ...(action.themeTask && { themeTask: true as const }),
          ...(action.computerUse
            ? { computerTask: true as const, computerProgress: "正在准备电脑任务…" }
            : {}),
          ...(action.threadId ? { threadId: action.threadId } : {}),
          retainedDraftRevision:
            action.promptOverride === undefined ||
            (replacing && current?.retainedDraftRevision === state.draftRevision)
              ? state.draftRevision
              : -1,
          ...(!action.imageCount && !action.fileAttachments?.length && !references.length
            ? { editablePrompt: true as const }
            : {}),
          ...(references.length
            ? {
                submittedHandles: references.map((r) => r.handle),
                resourceLabels: prompt.labels.map((label, index) => {
                  const handle = ordered[index]?.handle;
                  return { ...label, ...(handle && { browseHandle: handle }) };
                }),
              }
            : {}),
          ...(action.imageCount ? { imageCount: action.imageCount } : {}),
          ...(action.images?.length
            ? { imageAttachments: inlineImageLabels(action.images, action.imageNames) }
            : {}),
          ...(action.fileAttachments?.length ? { fileAttachments: action.fileAttachments } : {}),
          status: "pending",
          items: [],
          approvals: [],
          closedApprovalKeys: [],
        },
      ],
    };
  }

  const { workspacePath, requestId } = action.type === "receive" ? action.message : action.target;
  if (workspacePath !== state.workspacePath) return state;
  const event = action.type === "receive" ? action.message.event : undefined;
  const editing = state.editRequest;
  if (event?.type === "editRolledBack") {
    if (
      !editing ||
      editing.rolledBack ||
      editing.requestId !== requestId ||
      editing.threadId !== event.threadId ||
      editing.turnId !== event.turnId
    )
      return state;
    const index = state.turns.findIndex(
      (turn) => turn.threadId === editing.threadId && turn.turnId === editing.turnId,
    );
    if (index < 0) return state;
    const prompt = composeResourcePrompt(editing.text, editing.references ?? []);
    return {
      ...state,
      editRequest: { ...editing, rolledBack: true },
      turns: [
        ...state.turns.slice(0, index),
        {
          threadId: editing.threadId,
          requestId,
          prompt: prompt.text,
          ...(prompt.labels.length
            ? { resourceLabels: prompt.labels }
            : { editablePrompt: true as const }),
          editResend: true,
          discardedTurnId: editing.turnId,
          status: "pending",
          items: [],
          approvals: [],
          closedApprovalKeys: [],
        },
      ],
    };
  }
  if (event?.type === "error" && editing?.requestId === requestId) {
    // An error can arrive after a committed rollback or after losing its acknowledgement.
    // Re-read the host without replaying either mutation.
    return {
      ...state,
      editRequest: undefined,
      editFailure: {
        text: editing.text,
        message: event.message,
        ...(editing.rolledBack ? { discardedTurnId: editing.turnId } : {}),
      },
      turns: editing.rolledBack ? state.turns.slice(0, -1) : state.turns,
      history: { status: "loading", attempt: 1 },
    };
  }
  if (event?.type === "mobileSteer") {
    const turn = state.turns.find(
      (row) =>
        row.requestId === requestId &&
        row.threadId === event.threadId &&
        row.turnId === event.turnId,
    );
    if (!turn || turn.followUps?.some((row) => row.id === event.id)) return state;
    return {
      ...state,
      turns: state.turns.map((row) =>
        row === turn
          ? {
              ...row,
              followUps: [
                ...(row.followUps ?? []),
                {
                  id: event.id,
                  activityIndex: row.items.length,
                  prompt: event.text,
                  imageCount: event.imageAttachments?.length ?? 0,
                  imageAttachments: event.imageAttachments,
                  fileAttachments: event.fileAttachments,
                },
              ],
            }
          : row,
      ),
    };
  }
  if (event?.type === "mobileInput") {
    if (history.status !== "ready" || (history.threadId ?? current?.threadId) !== event.threadId)
      return state;
    if (current?.status === "pending" || state.turns.some((row) => row.requestId === requestId))
      return state;
    if (event.editFrom)
      return {
        ...state,
        editRequest: { ...event.editFrom, threadId: event.threadId, requestId, text: event.text },
      };
    return {
      ...state,
      turns: [
        ...state.turns,
        {
          requestId,
          threadId: event.threadId,
          prompt: event.text,
          mobileInput: true,
          ...(event.computerUse && { computerTask: true as const }),
          ...(event.imageAttachments?.length
            ? {
                imageCount: event.imageAttachments.length,
                imageAttachments: event.imageAttachments,
              }
            : {}),
          ...(event.fileAttachments?.length ? { fileAttachments: event.fileAttachments } : {}),
          status: "pending",
          items: [],
          approvals: [],
          closedApprovalKeys: [],
        },
      ],
    };
  }
  if (event?.type === "queuedMessageStarting" || event?.type === "queuedMessageAbandoned") {
    const entry = state.queue.find(({ id }) => id === requestId);
    if (!entry || !sameTarget(entry.origin, event.origin)) return state;
    if (event.type === "queuedMessageAbandoned") {
      if (entry.abandoned && (!event.persistenceUnconfirmed || entry.persistenceUnconfirmed))
        return state;
      return {
        ...state,
        queue: state.queue.map((row) =>
          row === entry
            ? {
                ...row,
                abandoned: true,
                ...(event.persistenceUnconfirmed && { persistenceUnconfirmed: true as const }),
              }
            : row,
        ),
      };
    }
    if (
      entry.abandoned ||
      current?.status !== "completed" ||
      !matchesTurn(state, current, event.after) ||
      event.after.threadId !== entry.origin.threadId
    )
      return state;
    return {
      ...state,
      queue: state.queue.filter((row) => row !== entry),
      turns: [
        ...state.turns,
        {
          requestId,
          threadId: entry.origin.threadId,
          prompt: entry.prompt,
          ...(entry.references?.length && queuedReferencePrompt(entry.prompt, entry.references)),
          imageCount: entry.imageCount,
          queued: true,
          ...(entry.themeTask && { themeTask: true as const }),
          ...(entry.computerTask && { computerTask: true as const }),
          ...(entry.imageAttachments?.length ? { imageAttachments: entry.imageAttachments } : {}),
          ...(entry.fileAttachments?.length ? { fileAttachments: entry.fileAttachments } : {}),
          status: "pending",
          items: [],
          approvals: [],
          closedApprovalKeys: [],
        },
      ],
    };
  }
  if (current?.status !== "pending" || current.requestId !== requestId) return state;
  if (action.type !== "receive") {
    if (current.threadId !== action.target.threadId || current.turnId !== action.target.turnId)
      return state;
    const requested = current.stop?.status === "requested";
    if (action.type === "requestStop" ? requested : !requested) return state;
    const stop: ChatTurn["stop"] =
      action.type === "requestStop"
        ? { status: "requested" }
        : { status: "failed", message: action.message };
    return { ...state, turns: [...state.turns.slice(0, -1), { ...current, stop }] };
  }

  if (!event) return state;
  let draft = state.draft;
  let resourceReferences = state.resourceReferences;
  let queue = state.queue;
  let next: ChatTurn;
  if (event.type === "error") {
    // The placeholder knows the thread, but only a correlated turn event gives it a turn ID.
    if (
      !event.recoveryStatus &&
      current.continueFromTurnId !== undefined &&
      current.turnId === undefined
    ) {
      return {
        ...state,
        continuationError: event.message,
        turns: state.turns.slice(0, -1),
      };
    }
    next = {
      ...current,
      status: event.recoveryStatus === "running" ? "unknown" : (event.recoveryStatus ?? "failed"),
      ...(event.recoveryStatus ? { recoveryStatus: event.recoveryStatus } : {}),
      stop: undefined,
      approvals: [],
      closedApprovalKeys: [],
      planQuestions: undefined,
      error: event.message,
      ...(event.failureKind && { failureKind: event.failureKind }),
      ...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
    };
    delete next.computerProgress;
    if (event.recoveryStatus && current.retainedDraftRevision !== undefined) {
      if (state.draftRevision === current.retainedDraftRevision) {
        draft = "";
      }
      if (
        state.draftRevision === current.retainedDraftRevision &&
        current.submittedHandles?.length
      ) {
        resourceReferences = resourceReferences?.filter(
          (r) => !current.submittedHandles!.includes(r.handle),
        );
        if (!resourceReferences?.length) resourceReferences = undefined;
      }
      delete next.submittedHandles;
      // Consume only this submission's attachment IDs, even if the ACK was lost.
      delete next.retainedDraftRevision;
    }
    if (
      !event.recoveryStatus &&
      !current.mobileInput &&
      !current.queued &&
      current.pausedQueueId === undefined &&
      current.continueFromTurnId === undefined &&
      !current.editResend &&
      current.retainedDraftRevision === undefined
    )
      draft ||= current.prompt;
  } else {
    const threadId = current.threadId;
    if (threadId !== undefined && threadId !== event.threadId) return state;
    if ("turnId" in event && current.turnId !== undefined && current.turnId !== event.turnId)
      return state;
    next = { ...current };
    if (current.computerProgress !== undefined && event.type !== "turn" && event.type !== "thread")
      return state;
    delete next.computerProgress;
    if (event.type === "connection") {
      next.connection = event.connection;
      next.retryHistory = recordRetry(current.retryHistory, event.connection, current.connection);
    } else if (event.type !== "thread" && event.type !== "turn") delete next.connection;
    next.threadId = event.threadId;
    if (event.type === "turn") {
      if (event.fileAttachments) next.fileAttachments = event.fileAttachments;
      if (event.modelDisplay) {
        if (!next.modelDisplay && state.turns.length > 1)
          next.previousModelDisplay = state.modelDisplay;
        next.modelDisplay = event.modelDisplay;
      }
      if (validStartTime(event.startedAtMs)) next.startedAtMs = event.startedAtMs;
    }
    if ("turnId" in event) {
      next.turnId = event.turnId;
      // A scoped turn event proves the paused item started; RPC receipt alone does not.
      if (current.pausedQueueId !== undefined && current.turnId === undefined)
        queue = queue.filter(({ id }) => id !== current.pausedQueueId);
    }
    if (
      current.retainedDraftRevision !== undefined &&
      (event.type === "turn" || event.type === "completed")
    ) {
      // Do not erase edits made while the host was validating this submission.
      if (state.draftRevision === current.retainedDraftRevision) draft = "";
      if (
        state.draftRevision === current.retainedDraftRevision &&
        current.submittedHandles?.length
      ) {
        resourceReferences = resourceReferences?.filter(
          (r) => !current.submittedHandles!.includes(r.handle),
        );
        if (!resourceReferences?.length) resourceReferences = undefined;
      }
      delete next.submittedHandles;
      delete next.retainedDraftRevision;
    }
    if (event.type === "stopUnconfirmed") {
      next.stop = {
        status: "failed",
        message: event.running
          ? "引擎报告原回合仍在运行；未再次发送停止请求。"
          : "无法核实原回合是否已停止，未自动重试。",
      };
    } else if (event.type === "planQuestionRequested") {
      if (current.planQuestions?.some(({ questionKey }) => questionKey === event.questionKey))
        return state;
      next.planQuestions = [...(current.planQuestions ?? []), event];
    } else if (event.type === "planQuestionClosed") {
      next.planQuestions = current.planQuestions?.filter(
        ({ questionKey, itemId }) => questionKey !== event.questionKey || itemId !== event.itemId,
      );
      if (event.answered?.itemId === event.itemId)
        next.answeredQuestions = mergeAnsweredQuestions(current.answeredQuestions, [
          event.answered,
        ]);
    } else if (
      event.type === "fileApprovalRequested" ||
      event.type === "commandApprovalRequested"
    ) {
      if (
        current.closedApprovalKeys.includes(event.approvalKey) ||
        current.approvals.some((approval) => approval.approvalKey === event.approvalKey)
      )
        return state;
      next.approvals = [...current.approvals, event];
    } else if (event.type === "fileApprovalClosed" || event.type === "commandApprovalClosed") {
      const approvals = current.approvals.filter(
        (approval) =>
          approval.approvalKey !== event.approvalKey ||
          approval.itemId !== event.itemId ||
          approval.turnId !== event.turnId,
      );
      if (approvals.length === current.approvals.length) return state;
      next.approvals = approvals;
      next.closedApprovalKeys = [...current.closedApprovalKeys, event.approvalKey];
      if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt)
        next.computerApprovalReceipts = mergeComputerApprovalReceipts(
          current.computerApprovalReceipts,
          [event],
        );
    } else if (event.type === "completed" || event.type === "interrupted") {
      if (event.type === "interrupted" && !current.stop) next.interruptedExternally = true;
      next.status = event.type;
      if (event.durationMs !== undefined) next.durationMs = event.durationMs;
      if (
        event.contextUsage &&
        current.threadId === event.threadId &&
        current.turnId === event.turnId
      )
        next.contextUsage = event.contextUsage;
      next.stop = undefined;
      next.approvals = [];
      next.planQuestions = undefined;
      next.closedApprovalKeys = [];
    } else if (event.type === "subAgentCompleted") {
      next.childCompletionId = event.itemId;
    } else if (event.type === "childThreadsCreated") {
      next.childThreadIds = mergeChildIds(current.childThreadIds, event.childThreadIds);
    } else if (isItemEvent(event)) {
      next.items = reconcileItem(current.items, event);
    }
  }
  if (next.status !== "pending") delete next.connection;
  if (next.status !== "pending") next.items = settleContextCompactions(next.items);
  return {
    ...state,
    ...(event.type === "error" && current.editResend && event.recoveryStatus
      ? {
          editFailure: {
            text: current.prompt,
            message: event.message,
            discardedTurnId: current.discardedTurnId,
          },
        }
      : {}),
    ...(editing?.requestId === requestId &&
    (event.type === "turn" || event.type === "completed" || event.type === "interrupted")
      ? { editRequest: undefined }
      : {}),
    ...(event.type === "turn" && event.modelDisplay ? { modelDisplay: event.modelDisplay } : {}),
    draft,
    resourceReferences,
    queue,
    turns: [...state.turns.slice(0, -1), next],
  };
}

function queuedReferencePrompt(text: string, refs: ComposerResourceReference[]) {
  const prompt = composeResourcePrompt(text, refs);
  return { prompt: prompt.text, resourceLabels: prompt.labels };
}
