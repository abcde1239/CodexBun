import { invalidateWorktree } from "@renderer/services/projectTools/worktreeChanges";
import { appendQuote, quoteText } from "@renderer/interactions/selection/selectionSnapshot";
import type { AgentScope } from "@shared/conversation/externalAgents";
import { AskInSideChat } from "@renderer/interactions/selection/TextSelection";
import { Notification } from "@renderer/features/app/components/Notification";
import { useSentBubble } from "@renderer/features/threads/hooks/useSentBubble";
import { parkedHistoryBytes } from "../state/parkedHistory";
import { useThreadOccupancy } from "../hooks/useThreadOccupancy";
import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import { ConnectionStatus } from "./ConnectionStatus";
import { preferredApprovalMode } from "@shared/settings/permissions";
import { useHostApprovals } from "@renderer/features/threads/hooks/useHostApprovals";
import { HostApprovalCard } from "./approvals/HostApprovalCard";
import {
  ChatRouteSkeleton,
  LoadingSkeleton,
} from "@renderer/features/app/components/LoadingSkeleton";
import { createRequestId } from "@renderer/services/conversations/requestId";
import { useThreadHistory } from "../hooks/useThreadHistory";
import {
  useChatRouteState,
  type ChatDraftHandoff,
  type ThreadDraftOwner,
} from "../hooks/useChatRouteState";
import { readAgentsConcurrencyPreference } from "@renderer/features/settings/preferences/agentsConcurrencyPreference";
import { isTurnActivityBlocked, statusLabel } from "../utils/turnStatus";
import { CompletedTurnFooter } from "./messages/CompletedTurnFooter";
import { ExternalWebLinkDialog } from "@renderer/features/messages/components/ExternalWebLinkDialog";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { useChatReview } from "../hooks/useChatReview";
import type { WebLinkRequest } from "@renderer/features/messages/components/ExternalWebLinkDialog";
import { ChatTranscript, type TranscriptReveal } from "./ChatTranscript";
import { RevealCommand, type CommandTarget } from "../state/commandReveal";
import { loadedCheckChanges, ThreadCheckChanges } from "../state/threadChecks";
import type { TurnOptions } from "@shared/composer/composerModel";
import { readDetachedReviewUpdate } from "@renderer/services/conversations/detachedReview";
import { isCodexThreadId } from "@shared/conversation/codexThreadId";
import { CONTINUE_PROMPT, type InterruptTurn } from "@shared/conversation/conversation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useContext,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ProjectLocation,
  type ProjectPickerOptions,
} from "@renderer/features/workspaces/components/ProjectLocation";
import {
  readingHistoryLock,
  textDraftLock,
} from "@renderer/features/workspaces/utils/projectPickerLock";
import { ProjectWelcome } from "@renderer/features/workspaces/components/ProjectWelcome";
import {
  permissionAvailable,
  useApprovalAvailability,
} from "@renderer/features/composer/hooks/useApprovalAvailability";
import {
  useDefaultChatPermission,
  useReadOnlyModePreference,
} from "@renderer/features/settings/preferences/readOnlyMode";
import {
  Composer,
  type ComposerAttachmentInput,
} from "@renderer/features/composer/components/Composer";
import {
  fileAttachmentLabels,
  inlineImageLabels,
} from "@renderer/features/messages/attachmentDisplay";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery";
import type { ComposerSlashAction } from "@renderer/features/composer/hooks/useComposerSuggestions";
import { useScopedComputerEnabled } from "@renderer/features/composer/hooks/useScopedComputerEnabled";
import { useMainChatPermission } from "../hooks/useMainChatPermission";
import {
  cancelQueuedMessage,
  decideFileApproval,
  decideCommandApproval,
  editQueuedMessage,
  interruptTurn,
  queueMessage,
  steerTurn,
  submitMessage,
  subscribeConversation,
} from "@renderer/services/conversations/conversation";
import * as recoveryService from "@renderer/services/conversations/conversation";
import { TurnReviewPanel } from "./review/TurnReviewPanel";
import { TurnChangeSummary } from "./review/TurnChangeSummary";
import { createPortal } from "react-dom";
import { ThreadPeekDialog } from "./navigation/ThreadPeekDialog";
import { usePublishRunningThread } from "../hooks/useThreadRunning";
import { answerPlanQuestion } from "@renderer/services/conversations/planMode";
import { PlanQuestionCard } from "./approvals/PlanQuestionCard";
import { ApprovalCard } from "./approvals/ApprovalCard";
import { McpDirectoryResult } from "./activity/McpDirectoryResult";
import { useMcpDirectory } from "../hooks/useMcpDirectory";
import { Fragment } from "react";
import type { ChildThreadRoute, RouteHistory } from "@shared/workspace/workspace";
import { commandStatus } from "./activity/CommandCard";
import { TurnMessages, TurnFailure } from "./messages/TurnMessages";
import { didChangeModel, ModelChangeNotice } from "./messages/ModelChangeNotice";
import { QueuedMessages } from "./messages/QueuedMessages";
import {
  activeTurnTarget,
  isEditablePrompt,
  lastEngineTurn,
  interruptedTurnTarget,
  queuedDraftNeighbor,
  type ChatState,
  type QueueEdit,
  type QueuedDraft,
} from "../state/chatState";

type ChatRoute = {
  id: number;
  foreground: boolean;
  savedThreadId?: string;
  onRetentionChange: (id: number, retained: boolean, parkedBytes?: number) => void;
};

export type ExternalAnswerDraft = (scope: AgentScope, text: string) => boolean;

export function Chat({
  route,
  routeHistory,
  projectPicker,
  projectPickerDraft,
  draftHandoff,
  externalAnswerDraft,
  verifyingPluginReference,
  onEditPendingDraft,
  interruptedBlankDrafts,
  threadDraft,
  workspacePath,
  turnReveal,
  navigationPending = false,
  registeredProject = false,
  projectlessThreadId,
  projectHome = false,
  workspaceName,
  threadSummary,
  onReadChildRoute,
  onReviewVisible,
  reviewSummaryButton,
  turnReviewSidebar,
  onOpenProjectFile,
  onOpenReviewThread,
  onNewChat,
  slashActions,
  onNavigationLock,
  onTurnSettled,
}: {
  route?: ChatRoute;
  routeHistory?: RouteHistory | null;
  projectPicker?: ProjectPickerOptions;
  projectPickerDraft?: string;
  draftHandoff?: ChatDraftHandoff;
  externalAnswerDraft?: RefObject<ExternalAnswerDraft | null>;
  verifyingPluginReference?: boolean;
  onEditPendingDraft?: (text: string) => void;
  interruptedBlankDrafts?: Map<string, string>;
  threadDraft?: ThreadDraftOwner;
  workspacePath: string;
  turnReveal?: TranscriptReveal;
  navigationPending?: boolean;
  registeredProject?: boolean;
  projectlessThreadId?: string | null;
  projectHome?: boolean | null;
  workspaceName?: string;
  reviewSummaryButton?: ReactNode;
  onReviewVisible?: (value: boolean) => void;
  turnReviewSidebar?: {
    panelOpen: boolean;
    visible: boolean;
    mount: HTMLDivElement | null;
    open: (opener: HTMLButtonElement) => void;
    close: () => void;
  };
  threadSummary?: (turns: ChatState["turns"], onAddSource?: () => void) => ReactNode;
  onReadChildRoute?: (threadId: string, route: ChildThreadRoute) => void;
  onOpenProjectFile?: (path: string, line?: number, endLine?: number) => void;
  onOpenReviewThread?: (threadId: string) => void;
  onNewChat?: () => void;
  slashActions?: readonly ComposerSlashAction[];
  onNavigationLock?: (reason: string) => void;
  onTurnSettled?: () => void;
}) {
  const { foreground = true, savedThreadId, id: routeId, onRetentionChange } = route ?? {};
  const [busyInput, setBusyInput] = useState<{ id: string; revision: number } | null>(null);
  const busyInputId = busyInput?.id;
  const { state, dispatch, editDraft, draftStaged, visibleDraft, visibleReferences } =
    useChatRouteState({
      submittingRevision: busyInput?.revision,
      threadDraft,
      workspacePath,
      projectPickerDraft,
      draftHandoff,
      interruptedBlankDrafts,
      projectHome,
      navigationPending,
      registeredProject,
      routeHistory,
    });
  // Review selection belongs to this route, not to the workbench.
  const availability = useApprovalAvailability(workspacePath, foreground);
  const defaultPermission = useDefaultChatPermission().value;
  const { enabled: showReadOnly } = useReadOnlyModePreference();
  const projectless =
    projectlessThreadId !== undefined ||
    !!projectPicker?.projectless ||
    workspacePath.startsWith("local-chat:");
  const projectFilesEnabled =
    isDesktop && foreground && registeredProject && !projectless && !navigationPending;
  const allowReadOnly = showReadOnly;
  const [review, setReview] = useState<{
    requestId: string;
    path?: string;
    revision: number;
  } | null>(null);
  const askSide = useContext(AskInSideChat);
  const quoteRef = useRef<((quote: string) => void) | null>(null);
  const reviewButton = useRef<HTMLButtonElement | null>(null);
  const [webLink, setWebLink] = useState<WebLinkRequest | null>(null);
  useLayoutEffect(() => {
    if (!foreground || navigationPending) setWebLink(null);
  }, [foreground, navigationPending]);
  useLayoutEffect(() => {
    if (!foreground) setReview(null);
  }, [foreground]);
  const selectedTurn =
    foreground && review
      ? state.turns.find((turn) => turn.requestId === review.requestId)
      : undefined;
  const inlineReview = Boolean(selectedTurn && !turnReviewSidebar);
  const reviewVisible = inlineReview || Boolean(selectedTurn && turnReviewSidebar?.visible);
  useLayoutEffect(() => {
    onReviewVisible?.(inlineReview);
    return () => onReviewVisible?.(false);
  }, [onReviewVisible, inlineReview]);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (review === null && returnFocus.current) {
      returnFocus.current = false;
      if (foreground) reviewButton.current?.focus({ preventScroll: true });
    }
  }, [foreground, review]);
  const last = state.turns.at(-1);
  const approval = last?.approvals[0];
  const hostApproval = useHostApprovals().find(
    (row) =>
      foreground &&
      !navigationPending &&
      row.route?.workspacePath === workspacePath &&
      row.route.threadId === (last?.threadId ?? savedThreadId),
  );
  const pending = last?.status === "pending";
  const question = pending ? last.planQuestions?.[0] : undefined;
  const showingQuestion = Boolean(question && !approval && !hostApproval);
  const target = activeTurnTarget(state);
  const runningThreadId =
    target && target.workspacePath === workspacePath ? target.threadId : undefined;
  const publishRunningThread = usePublishRunningThread();
  // Project only a correlated main-chat owner. Stream updates do not change this row's lease.
  useLayoutEffect(() => {
    if (runningThreadId === undefined) return;
    const release = publishRunningThread?.(workspacePath, runningThreadId);
    return () => {
      release?.();
      invalidateWorktree(workspacePath);
    };
  }, [publishRunningThread, runningThreadId, workspacePath]);
  const [peekOwner, setPeekOwner] = useState<InterruptTurn | null>(null);
  const peekButton = useRef<HTMLButtonElement>(null);
  const chatSection = useRef<HTMLElement>(null);
  const restorePeekFocus = useRef(false);
  const currentPeek =
    foreground &&
    !navigationPending &&
    peekOwner &&
    target?.workspacePath === peekOwner.workspacePath &&
    target.requestId === peekOwner.requestId &&
    target.threadId === peekOwner.threadId &&
    target.turnId === peekOwner.turnId
      ? peekOwner
      : null;
  useLayoutEffect(() => {
    if (currentPeek) return;
    if (peekOwner) setPeekOwner(null);
    if (restorePeekFocus.current) {
      restorePeekFocus.current = false;
      if (foreground && !navigationPending) {
        const trigger = peekButton.current;
        (trigger && !trigger.disabled ? trigger : chatSection.current)?.focus({
          preventScroll: true,
        });
      }
    }
  }, [currentPeek, foreground, navigationPending, peekOwner]);
  const stopping = last?.stop?.status === "requested";
  const historyThreadId = state.history.status === "ready" ? state.history.threadId : undefined;
  const childRoute =
    registeredProject &&
    savedThreadId &&
    historyThreadId === savedThreadId &&
    state.history.status === "ready"
      ? state.history.childRoute
      : undefined;
  const childHistoryOnly = childRoute?.continuation === "history-only";
  useLayoutEffect(() => {
    if (foreground && !navigationPending && historyThreadId && childRoute)
      onReadChildRoute?.(historyThreadId, childRoute);
  }, [foreground, navigationPending, historyThreadId, childRoute, onReadChildRoute]);
  const occupied = useThreadOccupancy(
    workspacePath,
    savedThreadId ?? projectlessThreadId ?? historyThreadId ?? last?.threadId,
    foreground && !navigationPending && !pending && !state.editRequest && !last?.liveReview,
    dispatch,
  );
  const composerDisabled =
    childHistoryOnly ||
    occupied ||
    !foreground ||
    navigationPending ||
    state.history.status !== "ready" ||
    !!state.editRequest ||
    !!last?.liveReview;
  const permissionLocked = composerDisabled || stopping || (pending && !target);
  const working = last?.status === "pending" && !isTurnActivityBlocked(last);
  const hasRunningCommand =
    working &&
    last.items.some((item) => item.kind === "command" && commandStatus(item, true) === "running");
  const sentBubble = useSentBubble(state.turns.at(-1)?.requestId);
  const sending = useRef(false);
  const sendOptions = useRef<TurnOptions>(undefined);
  const editFlight = useRef<{ requestId: string; resolve: (started: boolean) => void }>(null);
  const stopRequested = useRef(false);
  const inputInFlight = useRef(false);
  const [inputError, setInputError] = useState("");
  const [updatingQueueId, setUpdatingQueueId] = useState<string | null>(null);
  const queueUpdateInFlight = useRef(false);
  const queuedAttachments = useRef(
    new Map<string, Pick<DurableQueueRow, "images" | "attachments">>(),
  );
  const restoringAttachments = useRef(
    new WeakMap<QueuedDraft, Pick<DurableQueueRow, "images" | "attachments">>(),
  );
  const queueScope = useRef<object | null>(null);
  const [recoveryAttempt, retryQueueRead] = useReducer((n: number) => n + 1, 0);
  const [unreadableQueue, setUnreadableQueue] = useState<string>();
  const [checkedQueueThread, setCheckedQueueThread] = useState<string>();
  const durableQueue = isDesktop && !projectless;
  const canListRecovered =
    durableQueue &&
    "listRecoveredQueue" in recoveryService &&
    typeof recoveryService.listRecoveredQueue === "function";
  const canRemoveRecovered =
    durableQueue &&
    "removeRecoveredQueue" in recoveryService &&
    typeof recoveryService.removeRecoveredQueue === "function";
  const selectedRecoveryId = threadDraft?.threadId;
  const recoveryThreadId =
    durableQueue &&
    state.history.status === "ready" &&
    state.workspacePath === workspacePath &&
    projectHome === false &&
    (!selectedRecoveryId || !historyThreadId || selectedRecoveryId === historyThreadId)
      ? selectedRecoveryId || historyThreadId
      : undefined;
  const recoveryActive = !composerDisabled && !currentPeek;
  const queueWaiting = state.queue.some((entry) => !entry.abandoned);
  const pausedSendingId = pending ? last.pausedQueueId : undefined;
  const queueDisabled = composerDisabled || Boolean(currentPeek || busyInputId || updatingQueueId);

  useLayoutEffect(() => {
    const scope = {};
    queueScope.current = scope;
    setCheckedQueueThread(undefined);
    if (canListRecovered && recoveryActive && recoveryThreadId) {
      const threadId = recoveryThreadId;
      void (async () => {
        try {
          const rows = await recoveryService.listRecoveredQueue({ workspacePath, threadId });
          if (queueScope.current !== scope) return;
          setUnreadableQueue(undefined);
          const entries: QueuedDraft[] = [];
          for (const {
            id,
            origin,
            text,
            images,
            attachments,
            options,
            persistenceUnconfirmed,
          } of rows) {
            if (origin.workspacePath !== workspacePath || origin.threadId !== threadId) continue;
            if (!text.trim() && !images.length && !attachments?.length) continue;
            const entry: QueuedDraft = {
              id,
              origin,
              prompt: text,
              imageCount: images.length,
              imageAttachments: inlineImageLabels(images),
              fileAttachments: fileAttachmentLabels(attachments),
              abandoned: true,
              recovered: true,
              ...(persistenceUnconfirmed && { persistenceUnconfirmed }),
              ...(options ? { options } : {}),
            };
            restoringAttachments.current.set(entry, { images, attachments });
            entries.push(entry);
          }
          dispatch({ type: "restoreQueuedDrafts", threadId, entries });
          setCheckedQueueThread(threadId);
        } catch {
          if (queueScope.current === scope) setUnreadableQueue(threadId);
        }
      })();
    }
    return () => {
      queueScope.current = null;
    };
  }, [canListRecovered, recoveryActive, recoveryThreadId, workspacePath, recoveryAttempt]);

  useLayoutEffect(() => {
    // Only rows accepted by the reducer may populate the live attachment map.
    for (const entry of state.queue) {
      const payload = restoringAttachments.current.get(entry);
      if (!payload) continue;
      queuedAttachments.current.set(entry.id, payload);
      restoringAttachments.current.delete(entry);
    }
    const present = new Set(state.queue.map((entry) => entry.id));
    for (const id of queuedAttachments.current.keys()) {
      if (!present.has(id)) queuedAttachments.current.delete(id);
    }
  }, [state.queue, busyInputId]);
  useLayoutEffect(() => {
    const attachments = queuedAttachments.current;
    return () => attachments.clear();
  }, []);
  const retainedSubmission = useRef<{
    requestId: string;
    resolve: (consume: boolean) => void;
  } | null>(null);
  const resumeFollowing = useRef<(() => void) | null>(null);
  const checkChanges = useMemo(() => loadedCheckChanges(state.turns), [state.turns]);
  const [commandReveal, setCommandReveal] = useState<TranscriptReveal>();
  const revealCommand = useCallback((target: CommandTarget) => {
    const request: TranscriptReveal = {
      turnId: target.turnId,
      command: target,
      finish: () => setCommandReveal((current) => (current === request ? undefined : current)),
    };
    setCommandReveal(request);
  }, []);
  const threadScope = useRef(savedThreadId);
  useLayoutEffect(() => {
    threadScope.current = savedThreadId;
  }, [savedThreadId]);
  useLayoutEffect(
    () =>
      subscribeConversation((message) => {
        if (message.workspacePath !== workspacePath) return;
        const threadId = threadScope.current;
        if ("detachedReview" in message) {
          const update = readDetachedReviewUpdate(message);
          if (threadId && update?.turn.threadId === threadId)
            dispatch({ type: "detachedReviewUpdate", update });
          return;
        }
        if (threadId && "threadId" in message.event && message.event.threadId !== threadId) return;
        // The reducer also checks the request and turn, including events without a thread ID.
        dispatch({ type: "receive", message });
      }),
    [workspacePath],
  );
  useLayoutEffect(() => {
    // A rejected continuation can be added and removed in one commit, leaving the same last turn.
    sending.current = pending || !!state.editRequest;
    stopRequested.current = stopping;
  }, [state.turns, state.editRequest, pending, stopping]);

  useLayoutEffect(() => {
    const flight = editFlight.current;
    if (!flight || state.editRequest?.requestId === flight.requestId) return;
    editFlight.current = null;
    flight.resolve(
      state.turns.some((turn) => turn.requestId === flight.requestId && !!turn.turnId),
    );
  }, [state.editRequest, state.turns]);

  useLayoutEffect(() => {
    const retained = retainedSubmission.current;
    if (!retained || last?.requestId !== retained.requestId) return;
    const waiting = last.retainedDraftRevision !== undefined;
    if (waiting && pending) return;
    retainedSubmission.current = null;
    retained.resolve(!waiting);
  }, [last, pending]);
  useLayoutEffect(
    () => () => {
      retainedSubmission.current?.resolve(false);
      retainedSubmission.current = null;
      editFlight.current?.resolve(false);
      editFlight.current = null;
    },
    [],
  );

  const attachmentPicker = useRef<HTMLInputElement>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [approvalDecisions, setApprovalDecisions] = useState(0);
  const canBackground = savedThreadId !== undefined && target?.threadId === savedThreadId;
  const keepRoute =
    savedThreadId !== undefined &&
    (pending ||
      queueWaiting ||
      !!state.editRequest ||
      !!last?.liveReview ||
      !!approval ||
      !!question);
  useLayoutEffect(() => {
    if (routeId !== undefined) onRetentionChange?.(routeId, keepRoute);
  }, [keepRoute, onRetentionChange, routeId]);
  useEffect(() => {
    if (foreground || keepRoute || routeId === undefined || !savedThreadId) return;
    // Only weigh replayable history. In particular, a rejected local prompt has no engine row.
    const local =
      state.editFailure ||
      state.queue.length ||
      state.turns.some(
        (turn) =>
          turn.status === "unknown" ||
          turn.recoveryStatus ||
          turn.liveReview ||
          (turn.status === "failed" && !turn.turnId),
      );
    onRetentionChange?.(routeId, false, local ? 0 : parkedHistoryBytes(state.turns));
  }, [
    foreground,
    keepRoute,
    onRetentionChange,
    routeId,
    savedThreadId,
    state.turns,
    state.editFailure,
    state.queue.length,
  ]);

  const refreshedBinding = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      !foreground ||
      savedThreadId ||
      !route ||
      !runningThreadId ||
      refreshedBinding.current === runningThreadId
    )
      return;
    refreshedBinding.current = runningThreadId;
    onTurnSettled?.(); // Resolve the newly bound saved id before allowing background navigation.
  }, [foreground, savedThreadId, route, runningThreadId, onTurnSettled]);
  let lockReason = "";
  if (state.editRequest) {
    lockReason = "正在编辑并重发消息，请稍候。";
  } else if (pending && (!canBackground || stopping)) {
    lockReason = "回合进行中，暂不能切换项目或对话。";
  } else if ((queueWaiting && !canBackground) || busyInputId || updatingQueueId) {
    lockReason = "消息正在排队或提交，暂不能切换项目或对话。";
  } else if (approvalDecisions) {
    lockReason = "正在提交审批，请稍后切换对话。";
  } else if (state.history.status === "loading") {
    lockReason = readingHistoryLock;
  } else if (
    attachmentBusy ||
    (pending &&
      last.retainedDraftRevision !== undefined &&
      (last.imageCount || last.fileAttachments?.length))
  ) {
    lockReason = "请等待读取附件，或发送、移除草稿中的图片和文件后再切换对话。";
  } else if (currentPeek) {
    lockReason = "请先关闭对话速览，再切换项目或对话。";
  } else if (!threadDraft?.key && state.resourceReferences?.length) {
    lockReason = "请先发送或移除草稿中的引用，再切换项目或对话。";
  } else if (state.draft && !threadDraft?.key) {
    lockReason = textDraftLock;
  }
  useLayoutEffect(() => {
    if (!foreground) return;
    onNavigationLock?.(lockReason);
    return () => onNavigationLock?.("");
  }, [foreground, lockReason, onNavigationLock]);
  const wasPending = useRef(false);
  const workPending = pending || queueWaiting;
  useEffect(() => {
    const settled = wasPending.current && !workPending;
    wasPending.current = workPending;
    if (settled && foreground && !navigationPending) onTurnSettled?.();
  }, [foreground, navigationPending, onTurnSettled, workPending]);

  const checkingOutcome =
    registeredProject &&
    last?.threadId &&
    (last.recoveryStatus === "unknown" || last.recoveryStatus === "running")
      ? last.requestId
      : undefined;
  const showManualHistoryCheck = useThreadHistory(
    workspacePath,
    state.history,
    foreground,
    navigationPending,
    dispatch,
    checkingOutcome,
    savedThreadId,
    Boolean(state.editFailure),
  );

  const expectedThreadId =
    savedThreadId ??
    state.turns.findLast((turn) => turn.threadId)?.threadId ??
    (projectlessThreadId !== undefined ? projectlessThreadId : projectHome ? null : undefined);
  const scopedComputerEnabled = useScopedComputerEnabled();
  const canUseComputer =
    !childRoute &&
    scopedComputerEnabled &&
    foreground &&
    (registeredProject || projectless) &&
    !navigationPending &&
    expectedThreadId !== undefined;
  const {
    reviewLaunch,
    reviewSettings,
    reviewEnabled,
    reviewScope,
    reviewTarget,
    prepareReview,
    launchDetachedReview,
  } = useChatReview({
    workspacePath,
    expectedThreadId,
    routeId,
    foreground,
    registeredProject: registeredProject && !childRoute,
    navigationPending,
    composerDisabled,
    clearDraft: () => editDraft(""),
  });
  const permissionIdentityMismatch =
    state.workspacePath !== workspacePath ||
    Boolean(savedThreadId && historyThreadId && savedThreadId !== historyThreadId);
  const permission = useMainChatPermission({
    workspacePath,
    routeId,
    savedThreadId,
    confirmedBlank: expectedThreadId === null,
    foreground: foreground && !permissionIdentityMismatch,
    turns: state.turns,
  });
  const defaultMode =
    preferredApprovalMode(availability.modes) ??
    ((allowReadOnly || projectless) && (!projectless || availability.status === "ready")
      ? "read-only"
      : null);
  const waitingForRoute = expectedThreadId === undefined && defaultPermission !== "inherit";
  const newChatDefault =
    expectedThreadId === null && defaultPermission !== "inherit" ? defaultPermission : undefined;
  const initialMode = newChatDefault
    ? permissionAvailable(availability, newChatDefault)
      ? newChatDefault
      : null
    : defaultMode;
  const nextPermissionMode =
    waitingForRoute || permissionIdentityMismatch || childHistoryOnly
      ? null
      : childRoute
        ? "read-only"
        : (permission.chosen ?? initialMode);

  const planScope = JSON.stringify([workspacePath, expectedThreadId]);
  const mcp = useMcpDirectory(workspacePath, planScope, foreground && !navigationPending);
  const directoryResult = mcp.snapshot && <McpDirectoryResult snapshot={mcp.snapshot} />;
  const [planSelection, setPlanSelection] = useState<string>();
  const planSelected = planSelection === planScope;
  const commitDraftAvailable = !composerDisabled && !reviewTarget && !planSelected && !currentPeek;
  useLayoutEffect(() => {
    // Offer this write only from the confirmed foreground parent, never from a parked chat.
    if (
      !externalAnswerDraft ||
      !registeredProject ||
      !savedThreadId ||
      savedThreadId !== historyThreadId ||
      !commitDraftAvailable ||
      draftStaged
    )
      return;
    const append: ExternalAnswerDraft = (scope, text) => {
      if (
        scope.workspacePath !== workspacePath ||
        scope.parentThreadId !== savedThreadId ||
        !text.trim()
      )
        return false;
      editDraft(appendQuote(visibleDraft, quoteText(text.replace(/\r\n?/g, "\n"))));
      return true;
    };
    externalAnswerDraft.current = append;
    return () => {
      if (externalAnswerDraft.current === append) externalAnswerDraft.current = null;
    };
  }, [
    externalAnswerDraft,
    registeredProject,
    savedThreadId,
    historyThreadId,
    workspacePath,
    commitDraftAvailable,
    draftStaged,
    visibleDraft,
    editDraft,
  ]);
  useEffect(() => {
    const context = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          workspacePath: string;
          threadId?: string;
          text: string;
          onApplied?: () => void;
        }>
      ).detail;
      if (
        foreground &&
        detail?.workspacePath === workspacePath &&
        (!detail.threadId || detail.threadId === savedThreadId) &&
        (!detail.onApplied || commitDraftAvailable)
      ) {
        editDraft([visibleDraft, detail.text].filter(Boolean).join("\n\n"));
        detail.onApplied?.();
      }
    };
    window.addEventListener("codexbun:ask-context", context);
    return () => window.removeEventListener("codexbun:ask-context", context);
  }, [foreground, workspacePath, savedThreadId, visibleDraft, editDraft, commitDraftAvailable]);
  const canSelectPlan =
    !childRoute &&
    !state.resourceReferences?.length &&
    isDesktop &&
    registeredProject &&
    !composerDisabled &&
    !pending &&
    !queueWaiting &&
    !stopping &&
    !busyInputId &&
    !currentPeek;

  const engineTail = lastEngineTurn(state.turns);
  const editableThread =
    !childRoute &&
    isDesktop &&
    registeredProject &&
    !composerDisabled &&
    !permissionIdentityMismatch &&
    isCodexThreadId(savedThreadId) &&
    (!historyThreadId || historyThreadId === savedThreadId) &&
    engineTail?.threadId === savedThreadId &&
    engineTail.turnId &&
    !state.queue.length &&
    (!canListRecovered || checkedQueueThread === savedThreadId) &&
    !state.turns.some(
      (turn) => turn.status === "pending" || turn.status === "unknown" || turn.recoveryStatus,
    ) &&
    !currentPeek &&
    !busyInputId &&
    !updatingQueueId &&
    !approvalDecisions &&
    nextPermissionMode &&
    permissionAvailable(availability, nextPermissionMode)
      ? savedThreadId
      : undefined;

  const currentEdit = useRef<{
    workspacePath: string;
    threadId: string;
    run: (turnId: string, text: string, refs?: ComposerResourceReference[]) => Promise<boolean>;
  }>(null);
  useLayoutEffect(() => {
    currentEdit.current = editableThread
      ? { workspacePath, threadId: editableThread, run: editMessage }
      : null;
    return () => {
      currentEdit.current = null;
    };
  });

  async function editMessage(turnId: string, text: string, refs?: ComposerResourceReference[]) {
    if (
      !editableThread ||
      !engineTail?.turnId ||
      !nextPermissionMode ||
      !permission.isCurrent() ||
      editFlight.current ||
      sending.current ||
      inputInFlight.current ||
      queueUpdateInFlight.current ||
      !text.trim()
    )
      return false;
    const target = state.turns.find((turn) => turn.turnId === turnId);
    if (
      !target ||
      !isEditablePrompt(target, editableThread) ||
      (text === target.prompt && !refs?.length)
    )
      return false;
    const editFrom = { turnId, expectedLastTurnId: engineTail.turnId, originalText: target.prompt };
    const requestId = createRequestId();
    const result = Promise.withResolvers<boolean>();
    editFlight.current = { requestId, resolve: result.resolve };
    sending.current = true;
    setInputError("");
    dispatch({
      type: "submitEdit",
      edit: { ...editFrom, requestId, threadId: editableThread, text, references: refs },
    });
    const options = sendOptions.current;
    void submitMessage({
      workspacePath,
      requestId,
      expectedThreadId: editableThread,
      permissionMode: nextPermissionMode,
      text,
      editFrom,
      ...(refs?.length && {
        resourceHandles: refs.map((ref) => ref.handle),
        resourceOffsets: refs.map((ref) => ref.draftOffset ?? 0),
      }),
      ...(options ? { options } : {}),
    }).catch((error: unknown) => {
      dispatch({
        type: "receive",
        message: {
          workspacePath,
          requestId,
          event: { type: "error", message: error instanceof Error ? error.message : String(error) },
        },
      });
    });
    return result.promise;
  }

  const requestEdit = useCallback(
    (turnId: string, text: string, refs?: ComposerResourceReference[]) => {
      const current = currentEdit.current;
      return current &&
        current.workspacePath === workspacePath &&
        current.threadId === editableThread
        ? current.run(turnId, text, refs)
        : Promise.resolve(false);
    },
    [workspacePath, editableThread],
  );

  function send(
    images: string[],
    options?: TurnOptions,
    attachmentInput?: ComposerAttachmentInput,
    origin?: {
      references?: ComposerResourceReference[];
      promptOverride?: string;
      computerUse?: true;
      themeTask?: true;
      replaceFailedRequest?: string;
    },
  ) {
    const promptOverride = origin?.promptOverride;
    const refs = origin?.references ?? state.resourceReferences;
    const attachments = attachmentInput?.files;
    const hasAttachments = Boolean(images.length || attachments?.length);
    if (
      (refs?.length &&
        (!isDesktop || !(registeredProject || projectless) || expectedThreadId === undefined)) ||
      currentPeek ||
      composerDisabled ||
      sending.current ||
      inputInFlight.current ||
      queueWaiting ||
      (!(promptOverride ?? state.draft).trim() && !hasAttachments)
    )
      return false;
    if (
      !permission.isCurrent() ||
      !nextPermissionMode ||
      !permissionAvailable(availability, nextPermissionMode)
    )
      return false;
    if (planSelected && !canSelectPlan) return false;
    if (reviewTarget && !reviewEnabled) {
      setInputError("此项目当前无法启动代码审查。");
      return false;
    }
    if (
      reviewTarget &&
      ((hasAttachments && !origin?.computerUse) || refs?.length || planSelected)
    ) {
      setInputError("代码审查不能附带图片、文件、资源或计划模式。");
      return false;
    }
    const turnOptions = reviewTarget
      ? { ...options, review: reviewTarget }
      : planSelected
        ? { ...options, collaborationMode: "plan" as const }
        : options;
    prepareReview();
    setPlanSelection(undefined);

    const requestId = createRequestId();
    sending.current = true;
    setInputError("");
    const permissionMode = reviewTarget ? "read-only" : nextPermissionMode;
    permission.noteSend(requestId, newChatDefault ? nextPermissionMode : undefined);
    resumeFollowing.current?.();
    const consumeAttachments =
      hasAttachments || refs?.length
        ? new Promise<boolean>((resolve) => {
            retainedSubmission.current = { requestId, resolve };
          })
        : true;
    const agentsConcurrencyLimit =
      isDesktop && foreground && registeredProject && expectedThreadId === null
        ? readAgentsConcurrencyPreference(workspacePath)
        : "inherit";
    sentBubble.submitted.current = requestId;
    dispatch({
      type: "submit",
      requestId,
      images,
      imageNames: attachmentInput?.imageNames,
      fileAttachments: fileAttachmentLabels(attachments),
      computerUse: origin?.computerUse,
      themeTask: origin?.themeTask,
      replaceFailedRequest: origin?.replaceFailedRequest,
      references: origin?.references,
      ...(promptOverride === undefined ? {} : { promptOverride }),
      imageCount: images.length,
      threadId: expectedThreadId ?? undefined,
    });
    void submitMessage({
      workspacePath,
      requestId,
      text: promptOverride ?? state.draft,
      ...(origin?.computerUse ? { computerUse: true as const } : {}),
      ...(refs?.length
        ? {
            resourceHandles: refs.map(({ handle }) => handle),
            resourceOffsets: refs.map(({ draftOffset }) => draftOffset ?? 0),
          }
        : {}),
      ...(projectless || childRoute || permissionMode !== "read-only" ? { permissionMode } : {}),
      ...(expectedThreadId === undefined ? {} : { expectedThreadId }),
      ...(agentsConcurrencyLimit === "inherit" ? {} : { agentsConcurrencyLimit }),
      ...(turnOptions ? { options: turnOptions } : {}),
      ...(images.length ? { images } : {}),
      ...(attachments?.length ? { attachments } : {}),
    }).catch((error: unknown) => {
      dispatch({
        type: "receive",
        message: {
          workspacePath,
          requestId,
          event: { type: "error", message: error instanceof Error ? error.message : String(error) },
        },
      });
    });
    return consumeAttachments;
  }

  const canResubmit =
    isDesktop &&
    foreground &&
    !composerDisabled &&
    !permissionIdentityMismatch &&
    expectedThreadId !== undefined &&
    !queueWaiting &&
    !state.queue.length &&
    !state.resourceReferences?.length &&
    !reviewTarget &&
    !planSelected &&
    !currentPeek &&
    !busyInputId &&
    !state.turns.some(
      (turn) => turn.status === "pending" || turn.status === "unknown" || turn.recoveryStatus,
    );

  function editFailedPrompt(turn: ChatState["turns"][number]) {
    return canResubmit &&
      turn.status === "failed" &&
      turn.editablePrompt &&
      !turn.turnId &&
      !turn.recoveryStatus &&
      !turn.editResend &&
      !turn.queued &&
      !turn.mobileInput &&
      !turn.continueFromTurnId &&
      (!turn.threadId || turn.threadId === expectedThreadId)
      ? async (text: string, references?: ComposerResourceReference[]) => {
          return send([], sendOptions.current, undefined, {
            promptOverride: text,
            references,
            ...(turn === last ? { replaceFailedRequest: turn.requestId } : {}),
          });
        }
      : undefined;
  }

  const continuationTarget =
    childRoute ||
    state.resourceReferences?.length ||
    composerDisabled ||
    currentPeek ||
    queueWaiting ||
    busyInputId
      ? undefined
      : interruptedTurnTarget(state);

  // No visible output does not prove the engine never started. Recover only
  // editable text, leaving the decision to send a new request to the user.
  const restoreInterruptedDraft = Boolean(
    continuationTarget &&
    last &&
    !visibleDraft &&
    !visibleReferences?.length &&
    isEditablePrompt(last, continuationTarget.threadId) &&
    !last.items.length &&
    !last.computerTask &&
    !last.themeTask &&
    !last.liveReview &&
    !last.mobileInput &&
    !last.queued &&
    !last.childThreadIds?.length &&
    !last.answeredQuestions?.length &&
    !last.computerApprovalReceipts?.length,
  );

  async function continueTurn(options?: TurnOptions) {
    if (!continuationTarget || sending.current || inputInFlight.current) return;
    if (restoreInterruptedDraft && last) {
      onEditPendingDraft?.(last.prompt);
      editDraft(last.prompt);
      return;
    }

    const requestId = createRequestId();
    sending.current = true;
    setInputError("");
    resumeFollowing.current?.();
    dispatch({ type: "continue", requestId, target: continuationTarget });
    try {
      await submitMessage({
        workspacePath,
        requestId,
        text: CONTINUE_PROMPT,
        expectedThreadId: continuationTarget.threadId,
        continueFromTurnId: continuationTarget.turnId,
        // Continuation is separate from a new send and never inherits the permission chooser.
        permissionMode: "read-only",
        ...(options ? { options } : {}),
      });
    } catch (error: unknown) {
      dispatch({
        type: "receive",
        message: {
          workspacePath,
          requestId,
          event: { type: "error", message: error instanceof Error ? error.message : String(error) },
        },
      });
    }
  }

  function followUp(
    kind: "queue" | "steer",
    images: string[],
    options?: TurnOptions,
    attachmentInput?: ComposerAttachmentInput,
    computerUse?: true,
    themeTask?: true,
  ) {
    const attachments = attachmentInput?.files;
    if (
      (state.resourceReferences?.length && (kind !== "queue" || computerUse || themeTask)) ||
      childRoute ||
      currentPeek ||
      !target ||
      composerDisabled ||
      stopping ||
      stopRequested.current ||
      inputInFlight.current ||
      (!state.draft.trim() && !images.length && !attachments?.length) ||
      (kind === "steer" && last?.approvals.length)
    )
      return false;
    if (
      kind === "queue" &&
      (!nextPermissionMode ||
        !permission.isCurrent() ||
        !permissionAvailable(availability, nextPermissionMode) ||
        expectedThreadId !== target.threadId)
    )
      return false;
    const input = {
      id: createRequestId(),
      prompt: state.draft,
      ...(computerUse && { computerTask: true as const }),
      ...(themeTask && { themeTask: true as const }),
      imageCount: images.length,
      imageAttachments: inlineImageLabels(images, attachmentInput?.imageNames),
      fileAttachments: fileAttachmentLabels(attachments),
    };
    const revision = state.draftRevision;
    const activityIndex = last?.items.length;
    inputInFlight.current = true;
    setBusyInput({ id: input.id, revision });
    if (kind === "steer") resumeFollowing.current?.();
    setInputError("");
    const message = {
      ...target,
      text: input.prompt,
      ...(images.length ? { images } : {}),
      ...(attachments?.length ? { attachments } : {}),
    };
    if (kind === "queue") {
      if (images.length || attachments?.length)
        queuedAttachments.current.set(input.id, { images, attachments });
      dispatch({
        type: "queueDraft",
        entry: {
          ...input,
          ...(state.resourceReferences?.length && { references: state.resourceReferences }),
          origin: target,
          ...(options ? { options } : {}),
        },
      });
    }
    const receipt: Promise<{ accepted: boolean; fileAttachments?: typeof input.fileAttachments }> =
      kind === "queue"
        ? queueMessage({
            ...message,
            queuedRequestId: input.id,
            ...(state.resourceReferences?.length && {
              resourceHandles: state.resourceReferences.map((r) => r.handle),
              resourceOffsets: state.resourceReferences.map((r) => r.draftOffset ?? 0),
            }),
            ...(computerUse && { computerUse }),
            permissionMode: nextPermissionMode ?? undefined,
            ...(options ? { options } : {}),
          }).then((result) => ({ accepted: result.queuedRequestId === input.id }))
        : steerTurn(message).then((result) => ({
            accepted: result.turnId === target.turnId,
            fileAttachments: result.fileAttachments,
          }));
    return receipt
      .then(({ accepted, fileAttachments }) => {
        if (!accepted) throw new Error("消息确认与请求不匹配。");
        dispatch({
          type: "acceptInput",
          revision,
          ...(kind === "steer"
            ? {
                steer: {
                  target,
                  input: {
                    ...input,
                    fileAttachments:
                      fileAttachments ??
                      input.fileAttachments?.map((file) => ({
                        ...file,
                        historyIndexUnconfirmed: true,
                      })),
                  },
                  activityIndex,
                },
              }
            : { queueAck: { id: input.id, origin: target } }),
        });
        return true;
      })
      .catch((error: unknown) => {
        if (kind === "queue") {
          queuedAttachments.current.delete(input.id);
          dispatch({ type: "removeQueuedDraft", id: input.id });
        }
        setInputError(
          kind === "queue"
            ? `排队失败，草稿已保留。${error instanceof Error ? error.message : ""}`
            : "未能确认引导消息已送达。草稿已保留，请先核对当前回复再重试。",
        );
        return false;
      })
      .finally(() => {
        inputInFlight.current = false;
        setBusyInput(null);
      });
  }

  async function updateQueue(entry: QueuedDraft, change?: QueueEdit) {
    if (queueDisabled || queueUpdateInFlight.current || inputInFlight.current) return false;
    if (entry.abandoned) {
      if (
        change ||
        pausedSendingId === entry.id ||
        (sending.current && !pending) ||
        entry.origin.workspacePath !== workspacePath ||
        (selectedRecoveryId && selectedRecoveryId !== entry.origin.threadId) ||
        (entry.recovered && recoveryThreadId !== entry.origin.threadId)
      )
        return false;
      if (!canRemoveRecovered) {
        if (entry.recovered) {
          setInputError("未能移除未发送的消息，请重试。");
          return false;
        }
        dispatch({ type: "removeQueuedDraft", id: entry.id });
        return true;
      }
    } else if (!entry.acknowledged) return false;
    if (
      change?.action === "edit" &&
      (change.text === entry.prompt ||
        (!change.text.trim() && !entry.imageCount && !entry.fileAttachments?.length))
    )
      return false;
    const neighbor =
      change && change.action !== "edit"
        ? queuedDraftNeighbor(state.queue, entry, change.action)
        : undefined;
    if (change && change.action !== "edit" && !neighbor) return false;

    queueUpdateInFlight.current = true;
    setUpdatingQueueId(entry.id);
    setInputError("");
    const params = { ...entry.origin, queuedRequestId: entry.id };
    const scopeAtUpdate = queueScope.current;
    try {
      if (!change) {
        if (entry.abandoned) {
          const result = await recoveryService.removeRecoveredQueue({
            workspacePath,
            threadId: entry.origin.threadId,
            id: entry.id,
          });
          if (result.removed !== true) throw new Error("未确认移除。");
        } else {
          await cancelQueuedMessage(params);
        }
        dispatch({ type: "removeQueuedDraft", id: entry.id });
      } else {
        const result = await editQueuedMessage({ ...params, ...change });
        if (result.updated !== true) throw new Error("未确认更新。");
        const scope = { type: "updateQueuedDraft" as const, id: entry.id, origin: entry.origin };
        if (change.action === "edit") {
          dispatch({ ...scope, ...change, previousText: entry.prompt });
        } else if (neighbor) {
          dispatch({ ...scope, ...change, neighborId: neighbor.id });
        }
      }
      return true;
    } catch {
      if (queueScope.current === scopeAtUpdate) {
        setInputError(
          entry.abandoned
            ? "未能移除未发送的消息，请重试。"
            : change
              ? "未能更新排队消息，请检查它是否已开始发送。"
              : "未能取消排队消息，请检查它是否已开始发送。",
        );
      }
      return false;
    } finally {
      queueUpdateInFlight.current = false;
      setUpdatingQueueId(null);
    }
  }

  function canSendPaused(entry: QueuedDraft) {
    if (childRoute) return false;
    return (
      entry.abandoned === true &&
      !queueDisabled &&
      !pending &&
      !queueWaiting &&
      entry.origin.workspacePath === workspacePath &&
      (!selectedRecoveryId || selectedRecoveryId === entry.origin.threadId) &&
      (!entry.recovered || recoveryThreadId === entry.origin.threadId) &&
      (expectedThreadId ?? (entry.recovered ? recoveryThreadId : undefined)) ===
        entry.origin.threadId &&
      Boolean(entry.prompt.trim() || entry.imageCount || entry.fileAttachments?.length) &&
      !!nextPermissionMode &&
      permissionAvailable(availability, nextPermissionMode)
    );
  }

  async function sendPaused(entry: QueuedDraft) {
    if (
      !canSendPaused(entry) ||
      !nextPermissionMode ||
      !permission.isCurrent() ||
      sending.current ||
      inputInFlight.current ||
      queueUpdateInFlight.current
    )
      return;
    const { images, attachments } = queuedAttachments.current.get(entry.id) ?? {};
    if (
      (images?.length ?? 0) !== entry.imageCount ||
      (attachments?.length ?? 0) !== (entry.fileAttachments?.length ?? 0)
    ) {
      setInputError("排队消息的附件已不可用，未发送消息。");
      return;
    }

    const requestId = createRequestId();
    const threadId = entry.origin.threadId;
    sending.current = true;
    setInputError("");
    resumeFollowing.current?.();
    dispatch({ type: "submitPausedDraft", id: entry.id, requestId, threadId });
    try {
      await submitMessage({
        workspacePath,
        requestId,
        text: entry.prompt,
        expectedThreadId: threadId,
        permissionMode: nextPermissionMode,
        ...(durableQueue && (entry.recovered || canListRecovered || canRemoveRecovered)
          ? { recoveredQueueId: entry.id }
          : {}),
        ...(entry.options ? { options: entry.options } : {}),
        ...(images?.length ? { images } : {}),
        ...(attachments?.length ? { attachments } : {}),
      });
    } catch (error: unknown) {
      dispatch({
        type: "receive",
        message: {
          workspacePath,
          requestId,
          event: { type: "error", message: error instanceof Error ? error.message : String(error) },
        },
      });
    }
  }

  async function stop() {
    if (!target || stopping || stopRequested.current) return;
    // Block another stop or follow-up before React commits the requested state.
    stopRequested.current = true;
    dispatch({ type: "requestStop", target });
    // An acknowledgment only confirms receipt; the terminal event unlocks the composer.
    try {
      await interruptTurn(target);
    } catch (error) {
      dispatch({
        type: "stopFailed",
        target,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const landing =
    projectHome &&
    !directoryResult &&
    !!workspaceName &&
    !savedThreadId &&
    !state.turns.length &&
    state.history.status !== "failed";
  const showWelcome =
    !navigationPending &&
    !directoryResult &&
    !state.turns.length &&
    (landing || state.history.status === "ready");
  function openReview(requestId: string, trigger: HTMLButtonElement, path?: string) {
    reviewButton.current = trigger;
    setReview((current) => ({ requestId, path, revision: (current?.revision ?? 0) + 1 }));
    turnReviewSidebar?.open(trigger);
  }

  async function decideApproval(
    decision: import("@shared/conversation/conversation").DecideCommandApproval["decision"],
    computerApproval?: import("@shared/conversation/conversation").DecideCommandApproval["computerApproval"],
  ) {
    if (!last || !approval) return;
    const { approvalKey, threadId, turnId, itemId } = approval;
    const ref = { approvalKey, threadId, turnId, itemId };
    const scope = { workspacePath, requestId: last.requestId };
    const command = approval.type === "commandApprovalRequested";
    setApprovalDecisions((count) => count + 1);
    try {
      const answer = { ...scope, ...ref, decision };
      if (command)
        await decideCommandApproval({ ...answer, ...(computerApproval && { computerApproval }) });
      else if (decision === "accept" || decision === "decline")
        await decideFileApproval({ ...answer, decision });
      else throw new Error("文件审批仅支持单次决定。");
      if (command && approval.computerApproval) return;
      dispatch({
        type: "receive",
        message: {
          ...scope,
          event: { type: command ? "commandApprovalClosed" : "fileApprovalClosed", ...ref },
        },
      });
    } finally {
      setApprovalDecisions((count) => count - 1);
    }
  }

  // Park the controller, not the DOM: no hidden composers, dialogs, IDs, or keyboard listeners.
  if (!foreground) return null;
  if (occupied && !pending && !hostApproval && !approval)
    return (
      <div className="turn-workbench" data-review-open={false}>
        <section className="chat-route-wait">
          <div className="thread-occupied" role="status">
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.6"
              fill="none"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="5" y="10" width="14" height="11" rx="3" />
              <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14.5v2" />
            </svg>
            <strong>其他应用正在使用此会话</strong>
            <span>在其他应用中关闭此会话后，这里会自动恢复。</span>
          </div>
        </section>
      </div>
    );
  if (
    (savedThreadId || projectlessThreadId) &&
    !hostApproval &&
    !approval &&
    !state.editRequest &&
    !state.editFailure &&
    !state.turns.length &&
    state.history.status === "loading"
  )
    return <ChatRouteSkeleton label="正在打开会话…" />;

  return (
    <div className="turn-workbench" data-review-open={inlineReview}>
      <section
        className="chat"
        ref={chatSection}
        tabIndex={-1}
        data-established-thread={state.turns.length > 0 || threadSummary != null || undefined}
        data-project-home={landing || undefined}
        data-empty-conversation={showWelcome || undefined}
        aria-labelledby="chat-heading"
      >
        <h2 id="chat-heading" className="chat-sr-only">
          项目对话
        </h2>
        <RevealCommand.Provider value={foreground ? revealCommand : undefined}>
          <ThreadCheckChanges.Provider value={checkChanges}>
            {threadSummary?.(
              state.turns,
              composerDisabled || approval || hostApproval || question || attachmentBusy
                ? undefined
                : () => attachmentPicker.current?.click(),
            )}
          </ThreadCheckChanges.Provider>
        </RevealCommand.Provider>

        <ChatTranscript
          selectionActions={
            navigationPending
              ? undefined
              : {
                  add:
                    composerDisabled || approval || hostApproval || question
                      ? undefined
                      : (quote) => quoteRef.current?.(quote),
                  side: childRoute || childHistoryOnly ? undefined : askSide,
                  confirmLink: isDesktop ? setWebLink : undefined,
                }
          }
          workspacePath={workspacePath}
          dispatch={dispatch}
          foreground={foreground}
          reveal={commandReveal ?? turnReveal}
          historyStatus={state.history.status}
          turns={state.turns}
          resumeFollowing={resumeFollowing}
          busy={navigationPending || state.history.status === "loading"}
        >
          {(start) => (
            <>
              {showWelcome && <ProjectWelcome name={projectless ? undefined : workspaceName} />}
              {!mcp.snapshot?.after && directoryResult}
              {state.turns.slice(start).map((turn, offset) => {
                const index = start + offset;
                const previousModel = turn.previousModelDisplay;
                const modelChanged = didChangeModel(previousModel, turn.modelDisplay);
                return (
                  <Fragment key={turn.requestId}>
                    {modelChanged && previousModel && turn.modelDisplay && (
                      <ModelChangeNotice from={previousModel} to={turn.modelDisplay} />
                    )}
                    <article
                      ref={index === state.turns.length - 1 ? sentBubble.lastTurn : undefined}
                      className="chat-turn"
                      data-turn-index={index}
                      tabIndex={-1}
                    >
                      <TurnMessages
                        checkChanges={checkChanges}
                        revealCommandId={
                          commandReveal?.command?.threadId === turn.threadId &&
                          commandReveal?.turnId === turn.turnId
                            ? commandReveal?.command?.itemId
                            : undefined
                        }
                        onImplementPlan={
                          !childRoute &&
                          registeredProject &&
                          foreground &&
                          !composerDisabled &&
                          !pending &&
                          !state.draft.trim() &&
                          !planSelected &&
                          !reviewTarget &&
                          turn.items.some((item) => item.kind === "reply" && item.plan)
                            ? (text) => {
                                void send([], sendOptions.current, undefined, {
                                  promptOverride: `请按以下计划执行；遵守当前权限范围。\n\n${text}`,
                                });
                              }
                            : undefined
                        }
                        turn={turn}
                        workspacePath={workspacePath}
                        projectFilesEnabled={projectFilesEnabled}
                        onOpenProjectFile={navigationPending ? undefined : onOpenProjectFile}
                        onConfirmWebLink={isDesktop && !navigationPending ? setWebLink : undefined}
                        previewProjectImages={
                          isDesktop && foreground && registeredProject && !navigationPending
                        }
                        editFailedPrompt={editFailedPrompt(turn)}
                        editMessage={
                          editableThread && isEditablePrompt(turn, editableThread)
                            ? requestEdit
                            : undefined
                        }
                      />
                      {turn.status === "interrupted" && turn !== last && (
                        <p className="chat-status">{statusLabel(turn)}</p>
                      )}
                      {(turn.status === "unknown" || turn.recoveryStatus) && (
                        <p className="chat-status">
                          {turn.liveReview
                            ? "正在独立审查…"
                            : turn.recoveryStatus || turn.error
                              ? turn.error
                              : "上次回复结果未知。请先核对文件和命令记录，再决定是否继续。"}
                          {turn === last &&
                            !turn.liveReview &&
                            (turn.status === "unknown" || turn.recoveryStatus === "running") &&
                            showManualHistoryCheck &&
                            turn.threadId &&
                            registeredProject &&
                            foreground &&
                            !navigationPending &&
                            state.history.status === "ready" && (
                              <button
                                className="chat-outcome-refresh"
                                type="button"
                                onClick={() => dispatch({ type: "refreshOutcome" })}
                              >
                                重新读取对话记录
                              </button>
                            )}
                        </p>
                      )}
                      {turn.status === "failed" && !turn.recoveryStatus && (
                        <TurnFailure
                          turn={turn}
                          queued={state.queue.some((entry) => entry.id === turn.pausedQueueId)}
                        />
                      )}
                      {turn.status !== "pending" && (
                        <TurnChangeSummary
                          items={turn.items}
                          workspacePath={workspacePath}
                          opened={reviewVisible && review?.requestId === turn.requestId}
                          previewEnabled={
                            foreground && !reviewVisible && !turnReviewSidebar?.panelOpen
                          }
                          disabled={navigationPending}
                          onReview={(trigger, path) => openReview(turn.requestId, trigger, path)}
                        />
                      )}
                      {turn.status === "completed" && <CompletedTurnFooter turn={turn} />}
                    </article>
                    {mcp.snapshot?.after === turn.requestId && directoryResult}
                  </Fragment>
                );
              })}
              {state.continuationError !== undefined && (
                <Notification type="error">
                  {!state.continuationError.includes("未发送继续请求") &&
                    "未能继续上次回复，可重试。"}
                  {state.continuationError}
                </Notification>
              )}
              {last?.stop?.status === "failed" && (
                <Notification type="error">{`停止请求未确认。${last.stop.message}`}</Notification>
              )}
              {state.history.status === "failed" && (
                <div>
                  <p role="alert" className="chat-error">
                    暂时无法同步这段对话。可以继续编辑草稿，同步后再发送。
                  </p>
                  <details>
                    <summary>错误详情</summary>
                    {state.history.message}
                  </details>
                  <button
                    className="chat-outcome-refresh"
                    type="button"
                    onClick={() => dispatch({ type: "retryHistory" })}
                  >
                    重新读取对话记录
                  </button>
                </div>
              )}
              <div
                className={
                  hasRunningCommand || (showingQuestion && !stopping)
                    ? "chat-sr-only"
                    : working
                      ? "chat-working-status"
                      : "chat-status"
                }
              >
                {working && last?.connection ? (
                  <ConnectionStatus connection={last.connection} history={last.retryHistory} />
                ) : (
                  <p
                    role="status"
                    className={
                      last?.status === "interrupted" && last.durationMs !== undefined
                        ? "chat-turn-duration"
                        : undefined
                    }
                  >
                    {working ? (
                      <span className={hasRunningCommand ? undefined : "activity-sweep"}>
                        {statusLabel(last)}
                      </span>
                    ) : state.history.status === "loading" ? null : (
                      statusLabel(last)
                    )}
                  </p>
                )}
              </div>
            </>
          )}
        </ChatTranscript>
        <div className="chat-input-tools">
          {childRoute && (
            <p className="chat-status">
              {childHistoryOnly ? "此子会话仅可查看历史。" : "此子会话仅支持手动只读续聊。"}
            </p>
          )}
          {landing && projectPicker && (
            <ProjectLocation
              {...projectPicker}
              name={workspaceName}
              path={workspacePath}
              draft={state.draft}
              blocked={
                projectPicker.blocked ||
                attachmentBusy ||
                composerDisabled ||
                pending ||
                Boolean(state.resourceReferences?.length)
              }
            />
          )}
          {recoveryActive && unreadableQueue && unreadableQueue === recoveryThreadId && (
            <p role="status" className="chat-status">
              无法读取此会话的暂停队列，未自动发送任何消息。{" "}
              <button type="button" onClick={retryQueueRead}>
                重试读取队列
              </button>
            </p>
          )}
          <QueuedMessages
            entries={state.queue.filter(
              (entry) =>
                !entry.recovered ||
                (entry.origin.workspacePath === workspacePath &&
                  entry.origin.threadId === recoveryThreadId),
            )}
            disabled={queueDisabled}
            updatingId={updatingQueueId}
            sendingId={pausedSendingId}
            canSend={canSendPaused}
            onSend={(entry) => void sendPaused(entry)}
            onCancel={(entry) => void updateQueue(entry)}
            onUpdate={updateQueue}
          />
          {inputError && (
            <Notification type="error" onClose={() => setInputError("")}>
              {inputError}
            </Notification>
          )}
          {state.editFailure && (
            <div className="chat-error">
              <p role="alert">
                {state.editFailure.discardedTurnId
                  ? "已回滚对话记录，未确认重发成功。"
                  : "未确认编辑结果。"}{" "}
                {state.editFailure.message}
              </p>
              <details>
                <summary>查看待重发文字</summary>
                <pre>{state.editFailure.text}</pre>
              </details>
              {state.history.status === "ready" && (
                <button type="button" onClick={() => dispatch({ type: "dismissEditFailure" })}>
                  关闭提示
                </button>
              )}
            </div>
          )}
          {reviewTarget && (
            <p role="status">
              已准备专用代码审查，将以只读方式提交。
              <button type="button" onClick={() => prepareReview()}>
                改为普通消息
              </button>
            </p>
          )}
          {reviewLaunch?.kind === "starting" && (
            <LoadingSkeleton scene="control" label="正在启动独立审查" />
          )}
          {reviewLaunch?.kind === "error" && (
            <Notification type="error">未能确认独立审查已启动，请先检查项目会话列表。</Notification>
          )}
          {reviewLaunch?.kind === "started" &&
            reviewLaunch.receipt.workspacePath === workspacePath && (
              <div>
                <span className="chat-sr-only" role="status">
                  已启动独立审查。
                </span>
                {onOpenReviewThread && (
                  <button
                    type="button"
                    disabled={Boolean(lockReason)}
                    onClick={() => onOpenReviewThread(reviewLaunch.receipt.reviewThreadId)}
                  >
                    打开审查会话
                  </button>
                )}
              </div>
            )}
        </div>
        {!childHistoryOnly && (
          <Composer
            quoteRef={quoteRef}
            attachmentPicker={attachmentPicker}
            verifyingPluginReference={verifyingPluginReference}
            replacement={
              approval || hostApproval || question ? (
                <>
                  {approval ? (
                    <ApprovalCard
                      key={approval.approvalKey}
                      approval={approval}
                      onDecide={decideApproval}
                      editingDraft={Boolean(state.draft)}
                    />
                  ) : (
                    hostApproval && (
                      <HostApprovalCard
                        key={hostApproval.id}
                        request={hostApproval}
                        editingDraft={!!state.draft}
                      />
                    )
                  )}
                  {last && question && (
                    <div className="plan-questions-slot" hidden={!showingQuestion}>
                      <PlanQuestionCard
                        key={JSON.stringify([last.requestId, question.questionKey])}
                        request={question}
                        disabled={
                          !showingQuestion || composerDisabled || stopping || Boolean(currentPeek)
                        }
                        onAnswer={async (answers) => {
                          const { threadId, turnId, itemId, questionKey } = question;
                          await answerPlanQuestion({
                            workspacePath,
                            requestId: last.requestId,
                            threadId,
                            turnId,
                            itemId,
                            questionKey,
                            answers,
                          });
                        }}
                      />
                    </div>
                  )}
                </>
              ) : undefined
            }
            inheritedModel={state.modelDisplay}
            resourceReferences={visibleReferences}
            onResourceReferencesChange={
              (registeredProject || projectless) &&
              foreground &&
              expectedThreadId !== undefined &&
              !navigationPending &&
              !planSelected
                ? (references) => dispatch({ type: "editReferences", references })
                : undefined
            }
            themeToolEnabled={
              isDesktop &&
              registeredProject &&
              foreground &&
              !navigationPending &&
              !!nextPermissionMode &&
              nextPermissionMode !== "read-only"
            }
            projectFilesEnabled={projectFilesEnabled}
            onOpenProjectFile={projectFilesEnabled ? onOpenProjectFile : undefined}
            catalogEnabled={
              (registeredProject || projectless) && foreground && isDesktop && !navigationPending
            }
            placeholder="问问 CodexBun"
            externalParent={
              isDesktop &&
              registeredProject &&
              foreground &&
              !navigationPending &&
              !childRoute &&
              expectedThreadId
                ? expectedThreadId
                : undefined
            }
            workspacePath={workspacePath}
            newChat={expectedThreadId === undefined ? projectHome : expectedThreadId === null}
            draft={visibleDraft}
            draftStaged={draftStaged}
            disabled={composerDisabled}
            onNewChat={composerDisabled || lockReason ? undefined : onNewChat}
            onPrepareReview={
              !childRoute && registeredProject && foreground
                ? (target, text) => {
                    prepareReview(target);
                    editDraft(text);
                  }
                : undefined
            }
            onStartDetachedReview={
              !childRoute &&
              isDesktop &&
              registeredProject &&
              foreground &&
              expectedThreadId !== undefined
                ? (target) => void launchDetachedReview(target)
                : undefined
            }
            reviewBlocked={Boolean(
              !reviewEnabled ||
              queueWaiting ||
              busyInputId ||
              currentPeek ||
              reviewTarget ||
              sending.current ||
              reviewLaunch?.kind === "starting",
            )}
            reviewScope={reviewScope}
            desktopPetEnabled={isDesktop && foreground}
            onMcp={
              isDesktop
                ? () => {
                    resumeFollowing.current?.();
                    void mcp.query(last?.requestId);
                  }
                : undefined
            }
            mcpBlocked={
              !registeredProject ||
              composerDisabled ||
              queueWaiting ||
              !!busyInputId ||
              !!currentPeek ||
              sending.current
            }
            slashActions={!childRoute && !composerDisabled ? slashActions : undefined}
            permissions={{
              mode: nextPermissionMode,
              allowReadOnly: allowReadOnly || Boolean(childRoute),
              availability,
              scope: permission.scope,
              saveError: permission.saveError,
              disabled: Boolean(childRoute) || permissionLocked || permissionIdentityMismatch,
              onChange: (mode) => {
                if (
                  !childRoute &&
                  !permissionLocked &&
                  !permissionIdentityMismatch &&
                  (!sending.current || pending)
                ) {
                  permission.select(mode);
                }
              },
            }}
            plan={
              canSelectPlan
                ? {
                    selected: planSelected,
                    onToggle: () => setPlanSelection(planSelected ? undefined : planScope),
                  }
                : undefined
            }
            pending={pending}
            onStop={target ? stop : undefined}
            stopping={stopping}
            interrupted={last?.status === "interrupted"}
            restoreInterruptedDraft={restoreInterruptedDraft}
            onContinue={
              continuationTarget && !planSelected
                ? (options) => void continueTurn(options)
                : undefined
            }
            moreTriggerRef={peekButton}
            onPeek={
              isDesktop &&
              pending &&
              target &&
              !composerDisabled &&
              !projectPicker?.projectless &&
              !webLink
                ? () => {
                    restorePeekFocus.current = true;
                    setPeekOwner(target);
                  }
                : undefined
            }
            onEdit={(text) => {
              onEditPendingDraft?.(text);
              editDraft(text);
            }}
            onAttachmentBusyChange={setAttachmentBusy}
            sendOptionsRef={sendOptions}
            onSend={send}
            onQueueComputer={
              canUseComputer && target
                ? (images, options, files) => followUp("queue", images, options, files, true)
                : undefined
            }
            onSendComputer={
              canUseComputer
                ? (images, options, files) => send(images, options, files, { computerUse: true })
                : undefined
            }
            onQueue={
              !childRoute && target
                ? (images, options, attachments, origin) =>
                    followUp("queue", images, options, attachments, undefined, origin?.themeTask)
                : undefined
            }
            onSteer={
              !childRoute && target && !last?.approvals.length && !last?.planQuestions?.length
                ? (images, options, attachments) => followUp("steer", images, options, attachments)
                : undefined
            }
            submissionPending={busyInput !== null || (!pending && queueWaiting)}
          />
        )}
        {currentPeek && (
          <ThreadPeekDialog
            owner={currentPeek}
            createId={createRequestId}
            onReturn={() => setPeekOwner(null)}
          />
        )}
      </section>
      {webLink && !navigationPending && (
        <ExternalWebLinkDialog target={webLink} onClose={() => setWebLink(null)} />
      )}
      {selectedTurn && inlineReview && (
        <TurnReviewPanel
          key={review?.revision}
          summaryButton={reviewSummaryButton}
          turn={selectedTurn}
          navigationEnabled={reviewSettings?.navigationEnabled}
          workspacePath={workspacePath}
          filePath={review?.path}
          onOpenFile={navigationPending ? undefined : onOpenProjectFile}
          onClose={() => {
            returnFocus.current = true;
            setReview(null);
          }}
        />
      )}
      {selectedTurn &&
        turnReviewSidebar?.mount &&
        createPortal(
          <TurnReviewPanel
            key={review?.revision}
            turn={selectedTurn}
            navigationEnabled={reviewSettings?.navigationEnabled}
            workspacePath={workspacePath}
            filePath={review?.path}
            onOpenFile={navigationPending ? undefined : onOpenProjectFile}
            onClose={turnReviewSidebar.close}
            embedded
          />,
          turnReviewSidebar.mount,
        )}
    </div>
  );
}
