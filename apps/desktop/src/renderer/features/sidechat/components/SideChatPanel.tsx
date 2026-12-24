import { ResourceButton } from "@renderer/interactions/contextMenu/ResourceButton";
import { TextSelection } from "@renderer/interactions/selection/TextSelection";
import { appendQuote } from "@renderer/interactions/selection/selectionSnapshot";
import { Notification } from "@renderer/features/app/components/Notification";
import { useSentBubble } from "@renderer/features/threads/hooks/useSentBubble";
import { turnStatus } from "@renderer/features/threads/locale";
import { ConnectionStatus } from "@renderer/features/threads/components/ConnectionStatus";
import {
  ComposerSkeleton,
  LoadingSkeleton,
} from "@renderer/features/app/components/LoadingSkeleton";
import { locale, notificationTitle } from "@codexbun/presentation/locale";
import { ComputerIcon } from "@renderer/features/composer/components/controls/ComputerIcon";
import { changedRange } from "@renderer/features/composer/components/resources/inlineResourceDraft";
import { createRequestId } from "@renderer/services/conversations/requestId";
import { useSideChatProgress, type SideChatTurn } from "../hooks/useSideChatProgress";
import { CopyAction } from "@renderer/features/projectTools/components/CopyAction";
import { formatTurnDuration } from "@renderer/features/threads/utils/formatTurnDuration";
import { AssistantReply } from "@renderer/features/messages/components/AssistantReply";
import { ExternalWebLinkDialog } from "@renderer/features/messages/components/ExternalWebLinkDialog";
import { GeneratedArtifactPreview } from "@renderer/features/messages/components/GeneratedArtifactPreview";
import {
  fileAttachmentLabels,
  inlineImageLabels,
} from "@renderer/features/messages/attachmentDisplay";
import {
  composerDropHandlers,
  transferredFiles,
} from "@renderer/interactions/pointer/composerDrop";
import { AttachmentFileInput } from "@renderer/features/composer/components/attachments/AttachmentFileInput";
import { ComposerAttachments } from "@renderer/features/composer/components/attachments/ComposerAttachments";
import { useComposerAttachments } from "@renderer/features/composer/hooks/useComposerAttachments";
import { UserAttachments } from "@renderer/features/threads/components/messages/UserAttachments";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { useScopedComputerEnabled } from "@renderer/features/composer/hooks/useScopedComputerEnabled";
import type { WebLinkRequest } from "@renderer/features/messages/components/ExternalWebLinkDialog";
import { useTranscriptScroll } from "@renderer/features/messages/hooks/useTranscriptScroll";
import { ComposerSendIcon } from "@renderer/features/composer/components/controls/ComposerSendIcon";
import { ComposerModelControls } from "@renderer/features/composer/components/controls/ComposerModelControls";
import { useComposerModels } from "@renderer/features/composer/hooks/useComposerModels";
import { ComposerPermissions } from "@renderer/features/composer/components/controls/ComposerPermissions";
import {
  permissionAvailable,
  useApprovalAvailability,
} from "@renderer/features/composer/hooks/useApprovalAvailability";
import {
  useDefaultChatPermission,
  useReadOnlyModePreference,
} from "@renderer/features/settings/preferences/readOnlyMode";
import { useMainChatPermission } from "@renderer/features/threads/hooks/useMainChatPermission";
import {
  ThreadSummary,
  ThreadSummaryTrigger,
  useSummaryRepository,
} from "@renderer/features/threads/components/navigation/ThreadSummary";
import { answerPlanQuestion } from "@renderer/services/conversations/planMode";
import { PlanQuestionCard } from "@renderer/features/threads/components/approvals/PlanQuestionCard";
import { ApprovalCard } from "@renderer/features/threads/components/approvals/ApprovalCard";
import { HostApprovalCard } from "@renderer/features/threads/components/approvals/HostApprovalCard";
import { useHostApprovals } from "@renderer/features/threads/hooks/useHostApprovals";
import {
  decideCommandApproval,
  decideFileApproval,
} from "@renderer/services/conversations/conversation";
import { preferredApprovalMode } from "@shared/settings/permissions";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  readAttachedThread,
  resetSideChat,
  sendSideChat,
} from "@renderer/services/conversations/sidechat";
import {
  SIDE_CHAT_PROMPT_LIMIT,
  SIDE_CHAT_VISIBLE_TURNS,
  type SideChatApproval,
  type SideChatSummary,
} from "@shared/conversation/sidechat";
import { AnsweredQuestions } from "@renderer/features/threads/components/approvals/AnsweredQuestions";
import { ComputerApprovalReceipts } from "@renderer/features/threads/components/approvals/ComputerApprovalReceipts";
import { mergeComputerApprovalReceipts } from "@renderer/features/threads/utils/computerApprovalReceipts";
import { mergeAnsweredQuestions } from "@renderer/features/threads/utils/answeredQuestions";
import { restoreSideChatTurn } from "../utils/restoreSideChatTurn";
import "./sidechat.css";

type Props = {
  workspacePath: string;
  workspaceName?: string;
  onOpenChanges?: () => void;
  conversationId?: string;
  parentThreadId?: string;
  initialQuote?: string;
  attachedThreadId?: string;
  onThreadBound?: (id: string) => void;
  onThreadReset?: () => void;
  active?: boolean;
  drafts?: Map<string, string>;
  projectSelectionPending?: boolean;
  onProjectNavigationLock?: (reason: string) => void;
};

function sideChatScope(workspace: string, id?: string) {
  return JSON.stringify([workspace, id]);
}

// Legacy tabs cache local history; the tab owner retires that cache on close.
export function forgetSideChat(workspace: string, id: string, drafts?: Map<string, string>) {
  const scope = sideChatScope(workspace, id);
  opened.delete(scope);
  drafts?.delete(scope);
}

export function SideChatPanel(props: Props) {
  const scope = sideChatScope(props.workspacePath, props.conversationId);
  return <SideChatRoute key={scope} scope={scope} {...props} />;
}

function SideChatRoute({ attachedThreadId, ...props }: Props & { scope: string }) {
  const { parentThreadId } = props;
  const [route, setRoute] = useState({
    parentThreadId,
    requested: attachedThreadId,
    initial: attachedThreadId,
    confirmed: undefined as string | undefined,
    version: 0,
  });
  if (route.requested !== attachedThreadId || route.parentThreadId !== parentThreadId) {
    // Echoing a confirmed bind from the tab owner must not remount a streaming turn.
    setRoute(
      parentThreadId === route.parentThreadId && attachedThreadId === route.confirmed
        ? { ...route, requested: attachedThreadId }
        : {
            parentThreadId,
            requested: attachedThreadId,
            initial: attachedThreadId,
            confirmed: undefined,
            version: route.version + 1,
          },
    );
  }
  const setConfirmed = useCallback((id?: string) => {
    setRoute((current) => ({ ...current, confirmed: id }));
  }, []);
  // A replacement route can't reuse a still-detaching host session from the old route.
  return (
    <ProjectSideChat
      key={route.version}
      initialThreadId={route.initial}
      setConfirmed={setConfirmed}
      {...props}
      freshSession={route.version > 0}
    />
  );
}
const opened = new Map<
  string,
  {
    threadId?: string;
    turns: SideChatTurn[];
    summary: SideChatSummary;
    receipt?: import("@shared/composer/composerModel").ModelDisplay;
    summaryOpen: boolean;
  }
>();
const emptySummary: SideChatSummary = { files: [], servers: [], children: [] };
const ignoreChanges = () => {};
const publishAttachedThreadsChanged = () =>
  window.dispatchEvent(new Event("codexbun:attached-threads-changed"));

function ProjectSideChat({
  workspacePath,
  workspaceName,
  onOpenChanges,
  conversationId: tabId,
  initialQuote,
  parentThreadId,
  initialThreadId,
  freshSession,
  onThreadBound,
  onThreadReset,
  setConfirmed,
  active = true,
  scope,
  drafts,
  projectSelectionPending,
  onProjectNavigationLock,
}: Props & {
  scope: string;
  initialThreadId?: string;
  freshSession: boolean;
  setConfirmed: (id?: string) => void;
}) {
  const [generatedTabId] = useState(() =>
    freshSession || (parentThreadId && !tabId) ? createRequestId() : undefined,
  );
  const conversationId = generatedTabId ?? tabId;
  // An attached chat reopens from the host, not from the cache of ephemeral side tabs.
  const saved = conversationId && !parentThreadId && !freshSession ? opened.get(scope) : undefined;
  const draftCache = parentThreadId ? undefined : drafts;
  const pickerModels = useComposerModels(workspacePath, "side");
  const availability = useApprovalAvailability(workspacePath, active);
  const allowReadOnly = useReadOnlyModePreference().enabled;
  const defaultMode = useDefaultChatPermission().value;
  const permission = useMainChatPermission({
    workspacePath,
    savedThreadId: conversationId && "side:" + conversationId,
    confirmedBlank: false,
    foreground: active,
    turns: [],
  });
  const mode =
    permission.chosen ??
    (defaultMode !== "inherit"
      ? defaultMode
      : (preferredApprovalMode(availability.modes) ?? (allowReadOnly ? "read-only" : null)));
  const canSend = !conversationId || (!!mode && permissionAvailable(availability, mode));
  const menuId = useId();
  const summaryId = useId();
  const summaryTrigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [receipt, setReceipt] = useState(saved?.receipt);
  const [turns, setTurns] = useState<SideChatTurn[]>(saved?.turns ?? []);
  const [threadId, setThreadId] = useState(saved?.threadId);
  const boundThread = useRef(saved?.threadId);
  const onThreadBoundRef = useRef(onThreadBound);
  useLayoutEffect(() => {
    onThreadBoundRef.current = onThreadBound;
  }, [onThreadBound]);
  const confirmThread = useCallback(
    (id: string, newBind = true) => {
      if (boundThread.current === id) return;
      boundThread.current = id;
      setThreadId(id);
      if (parentThreadId) {
        setConfirmed(id);
        onThreadBoundRef.current?.(id);
        if (newBind) publishAttachedThreadsChanged();
      }
    },
    [parentThreadId, setConfirmed],
  );
  const [summary, setSummary] = useState(saved?.summary ?? emptySummary);
  const [summaryOpen, setSummaryOpen] = useState(saved?.summaryOpen ?? false);
  const repository = useSummaryRepository(
    workspacePath,
    active && summaryOpen && threadId && onOpenChanges ? threadId : null,
  );
  const [approvals, setApprovals] = useState<SideChatApproval[]>([]);
  const routedHostApproval = useHostApprovals().find(
    ({ route }) =>
      !!threadId && route?.workspacePath === workspacePath && route.threadId === threadId,
  );
  const draftKey = conversationId ? scope : workspacePath;
  const [draft, setDraft] = useState(
    () => draftCache?.get(draftKey) ?? (freshSession ? "" : (initialQuote ?? "")),
  );
  const [computerDraft, setComputerDraft] = useState<string>();
  const [caret, setCaret] = useState(0);
  const computerSelected = !!draft && draft === computerDraft;
  const computerEnabled = useScopedComputerEnabled();
  const computerBlocked = computerSelected && !computerEnabled;
  const [dismissed, setDismissed] = useState(false);
  const computerToken =
    !dismissed &&
    computerEnabled &&
    conversationId &&
    !computerSelected &&
    !/@computer\s/iu.test(draft) &&
    /(?:^|[\s\p{Script=Han}，。！？：])@(\w*|电|电脑)$/u.exec(draft.slice(0, caret));
  const suggestComputer =
    computerToken &&
    ("computer".startsWith(computerToken[1].toLowerCase()) || "电脑".startsWith(computerToken[1]));
  function selectComputer() {
    if (!computerToken) return;
    const start = caret - computerToken[1].length - 1;
    const value = draft.slice(0, start) + "@Computer " + draft.slice(caret);

    revision.current++;
    setComputerDraft(value);
    setDraft(value);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(start + 10, start + 10);
    });
  }
  const attachments = useComposerAttachments();
  const picker = useRef<HTMLInputElement>(null);
  const tooLong = draft.length > SIDE_CHAT_PROMPT_LIMIT;
  const hasInput = Boolean(draft.trim() || attachments.items.length);
  const revision = useRef(0);
  useLayoutEffect(() => {
    if (draft) draftCache?.set(draftKey, draft);
    else draftCache?.delete(draftKey);
  }, [draft, draftCache, draftKey]);
  useLayoutEffect(() => {
    if (!conversationId || parentThreadId) return;
    opened.set(scope, {
      threadId,
      turns: turns.filter((turn) => turn.elapsed !== undefined),
      receipt,
      summary,
      summaryOpen,
    });
    while (opened.size > 48) opened.delete(opened.keys().next().value!);
  }, [conversationId, parentThreadId, scope, threadId, turns, receipt, summary, summaryOpen]);
  const [error, setError] = useState("");
  const [webLink, setWebLink] = useState<WebLinkRequest>();
  const [pending, setPending] = useState<"send" | "reset" | null>(null);
  const sentBubble = useSentBubble<HTMLDivElement>(turns.at(-1)?.id);
  const locked = useRef(false);
  const { operation, activeRequest } = useSideChatProgress({
    workspacePath,
    conversationId,
    lastTurnId: turns.at(-1)?.id ?? 0,
    confirmThread,
    setSummary,
    setApprovals,
    setTurns,
  });
  const transcriptScroll = useTranscriptScroll(turns);
  const { viewportRef, pauseFollowing } = transcriptScroll;
  const [hasOpened, setHasOpened] = useState(active);
  if (active && !hasOpened) setHasOpened(true);
  const [readingHistory, setReadingHistory] = useState(Boolean(parentThreadId && initialThreadId));
  const [readingEarlier, setReadingEarlier] = useState(false);
  const [historyError, setHistoryError] = useState(
    initialThreadId && !parentThreadId ? "缺少侧聊所属会话。" : "",
  );
  const [before, setBefore] = useState<string>();
  const historySequence = useRef(0);
  const scrollAnchor = useRef<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const anchor = scrollAnchor.current;
    const viewport = viewportRef.current;
    scrollAnchor.current = null;
    if (anchor && viewport) viewport.scrollTop = anchor.top + viewport.scrollHeight - anchor.height;
  }, [turns, before, viewportRef]);

  const loadHistory = useCallback(
    async (id: string, cursor?: string) => {
      if (!parentThreadId) return;
      const read = ++operation.current;
      locked.current = true;
      if (cursor) setReadingEarlier(true);
      else setReadingHistory(true);
      setHistoryError("");
      try {
        const rows = await readAttachedThread({
          workspacePath,
          parentThreadId,
          threadId: id,
          ...(cursor && { before: cursor }),
        });
        if (read !== operation.current) return;
        if (
          rows.some((row) => row.threadId !== id) ||
          (cursor && rows[0]?.historyBefore === cursor)
        )
          throw new Error("侧聊记录与当前会话不匹配。");
        const restored = rows.map((row) => restoreSideChatTurn(row, --historySequence.current));
        if (cursor && viewportRef.current) {
          const viewport = viewportRef.current;
          pauseFollowing();
          scrollAnchor.current = { top: viewport.scrollTop, height: viewport.scrollHeight };
        }
        setTurns((current) => {
          if (!cursor) return restored;
          const existing = new Set(current.map((row) => row.sourceTurnId));
          return [...restored.filter((row) => !existing.has(row.sourceTurnId)), ...current];
        });
        setBefore(rows[0]?.historyBefore);
        confirmThread(id, false);
      } catch (cause) {
        if (read === operation.current)
          setHistoryError(cause instanceof Error ? cause.message : "无法读取侧聊记录，请重试。");
      } finally {
        if (read === operation.current) {
          locked.current = false;
          setReadingHistory(false);
          setReadingEarlier(false);
        }
      }
    },
    [confirmThread, operation, parentThreadId, pauseFollowing, viewportRef, workspacePath],
  );
  useEffect(() => {
    if (hasOpened && initialThreadId) void loadHistory(initialThreadId);
  }, [hasOpened, initialThreadId, loadHistory]);
  const questionTurn = pending === "send" ? turns.at(-1) : undefined;
  const question = questionTurn?.questions?.[0];
  const waitingForAnswer = Boolean(question);

  const lockReason = pending
    ? "侧聊正在处理，暂不能切换项目。"
    : draft || attachments.items.length || attachments.reading
      ? "发送或清空侧聊草稿后可切换项目。"
      : "";
  // Remain registered when the pane or tab is hidden; only this composer owns this lock.
  useLayoutEffect(() => {
    onProjectNavigationLock?.(lockReason);
    return () => onProjectNavigationLock?.("");
  }, [lockReason, onProjectNavigationLock]);
  const historyBlocked = readingHistory || (Boolean(historyError) && !threadId);
  const actionsBlocked = Boolean(
    projectSelectionPending || pending || historyBlocked || readingEarlier,
  );
  const cannotAdd = actionsBlocked || attachments.reading;
  const approval = pending === "send" ? approvals[0] : undefined;
  const hostApproval = pending !== "reset" ? routedHostApproval : undefined;
  const approvalRequestId = activeRequest.current?.requestId;
  const showingQuestion = waitingForAnswer && !(approval && approvalRequestId) && !hostApproval;
  const replacingInput = Boolean((approval && approvalRequestId) || hostApproval || question);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusQuote = useRef(Boolean(initialQuote && !freshSession));
  useLayoutEffect(() => {
    const field = input.current;
    if (!focusQuote.current || !active || !field || replacingInput) return;
    focusQuote.current = false;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  });
  function addQuote(quote: string) {
    const next = appendQuote(draft, quote);
    revision.current++;
    if (computerSelected && !/@computer/iu.test(quote)) setComputerDraft(next);
    else setComputerDraft(undefined);
    setCaret(next.length);
    focusQuote.current = true;
    setDraft(next);
  }
  const wasReplacingInput = useRef(false);
  useLayoutEffect(() => {
    if (
      active &&
      wasReplacingInput.current &&
      !replacingInput &&
      document.hasFocus() &&
      document.activeElement === document.body
    ) {
      input.current?.focus({ preventScroll: true });
    }
    wasReplacingInput.current = replacingInput;
  }, [active, replacingInput]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !active ||
      actionsBlocked ||
      locked.current ||
      tooLong ||
      !hasInput ||
      attachments.reading ||
      !canSend ||
      computerBlocked ||
      !permission.isCurrent()
    )
      return;
    const submittedRevision = revision.current;
    locked.current = true;
    const id = ++operation.current;
    const started = Date.now();
    const requestId = createRequestId();
    const submitted = attachments.items;
    const images = attachments.images.map(({ url }) => url);
    const files = attachments.files.map(({ file }) => file);
    transcriptScroll.resumeFollowing();
    sentBubble.submitted.current = id;
    activeRequest.current = { requestId, id, threadId };
    setTurns((previous) => [
      ...previous,
      {
        prompt: draft,
        computerUse: computerSelected,
        reply: "",
        id,
        started,
        imageAttachments: inlineImageLabels(
          images,
          attachments.images.map(({ name }) => name),
        ),
        fileAttachments: fileAttachmentLabels(files),
      },
    ]);
    const settleAttachments = attachments.stage(submitted);
    setComputerDraft(undefined);
    setDraft("");
    setPending("send");
    setError("");
    try {
      const result = await sendSideChat({
        workspacePath,
        requestId,
        text: draft,
        ...(computerSelected && { computerUse: true as const }),
        ...(images.length ? { images } : {}),
        ...(files.length ? { attachments: files } : {}),
        ...(parentThreadId && { parentThreadId }),
        ...(conversationId &&
          mode && { conversationId, permissionMode: mode, expectedThreadId: threadId ?? null }),
        ...(pickerModels.options ? { options: pickerModels.options } : {}),
      });
      if (id !== operation.current) return;
      if (
        result.threadId &&
        activeRequest.current?.threadId &&
        result.threadId !== activeRequest.current.threadId
      )
        throw new Error("侧聊回执与当前会话不匹配。");
      if (result.threadId) confirmThread(result.threadId);
      if (result.summary) setSummary(result.summary);
      settleAttachments(true);
      setReceipt(result.modelDisplay);
      const elapsed = Math.max(0, Date.now() - started);
      setTurns((rows) =>
        (parentThreadId ? rows : rows.slice(-SIDE_CHAT_VISIBLE_TURNS)).map((row) =>
          row.id === id
            ? {
                ...row,
                reply: result.text,
                questions: undefined,
                answeredQuestions: mergeAnsweredQuestions(
                  row.answeredQuestions,
                  result.answeredQuestions,
                ),
                elapsed,
                generatedArtifacts: result.generatedArtifacts ?? row.generatedArtifacts,
                computerApprovalReceipts: mergeComputerApprovalReceipts(
                  row.computerApprovalReceipts,
                  result.computerApprovalReceipts,
                ),
              }
            : row,
        ),
      );
      if (parentThreadId && boundThread.current) publishAttachedThreadsChanged();
    } catch (cause) {
      if (id === operation.current) {
        settleAttachments(false);
        if (revision.current === submittedRevision) setDraft(draft);
        const elapsed = Math.max(0, Date.now() - started);
        setTurns((rows) =>
          rows.flatMap((row) => {
            if (row.id !== id) return [row];
            if (row.retryHistory) {
              return [
                {
                  ...row,
                  questions: undefined,
                  connection: undefined,
                  elapsed,
                  restoredStatus: "failed" as const,
                },
              ];
            }
            if (!row.answeredQuestions?.length) return [];
            return [{ ...row, questions: undefined, elapsed }];
          }),
        );
        setError(cause instanceof Error ? cause.message : "侧聊发送失败，请重试。");
      }
    } finally {
      if (id === operation.current) {
        activeRequest.current = null;
        setApprovals([]);
        locked.current = false;
        setPending(null);
      }
    }
  }

  async function reset() {
    if (!active || projectSelectionPending || pending === "reset") return;
    const resetOperation = ++operation.current;
    activeRequest.current = null;
    setTurns((rows) => rows.filter((row) => row.restoredStatus || row.elapsed !== undefined));
    setApprovals([]);
    setReadingHistory(false);
    setReadingEarlier(false);
    const submittedRevision = revision.current;
    locked.current = true;
    setPending("reset");
    setError("");
    try {
      await (conversationId
        ? resetSideChat(workspacePath, conversationId)
        : resetSideChat(workspacePath));
      if (resetOperation !== operation.current) return;
      setTurns([]);
      setReceipt(undefined);
      boundThread.current = undefined;
      setThreadId(undefined);
      setBefore(undefined);
      setHistoryError("");
      if (parentThreadId) {
        setConfirmed(undefined);
        onThreadReset?.();
      }
      setSummary(emptySummary);
      setSummaryOpen(false);
      setApprovals([]);
      if (revision.current === submittedRevision) setDraft("");
      attachments.clear();
      transcriptScroll.resumeFollowing();
    } catch (cause) {
      if (resetOperation === operation.current) {
        attachments.reveal();
        setError(cause instanceof Error ? cause.message : "侧聊重置失败，请重试。");
        if (readingHistory) setHistoryError("无法读取侧聊记录，请重试。");
      }
    } finally {
      if (resetOperation === operation.current) {
        locked.current = false;
        setPending(null);
      }
    }
  }

  return (
    <section className="sidechat" aria-label="项目侧聊">
      <header>
        {threadId && (
          <ThreadSummaryTrigger
            id={summaryId}
            label="侧聊摘要"
            open={summaryOpen}
            buttonRef={summaryTrigger}
            onToggle={() => setSummaryOpen(!summaryOpen)}
          />
        )}
        <button
          type="button"
          className="sidechat-more"
          aria-label="侧聊选项"
          data-hover-tag="侧聊选项"
          popoverTarget={menuId}
        >
          ⋯
        </button>
        <div ref={menu} className="sidechat-menu" id={menuId} popover="auto">
          <button
            type="button"
            onClick={() => {
              menu.current?.hidePopover?.();
              void reset();
            }}
            disabled={
              projectSelectionPending ||
              pending === "reset" ||
              (!draft &&
                !attachments.items.length &&
                !attachments.reading &&
                !turns.length &&
                !threadId &&
                !readingHistory &&
                !historyError &&
                !error &&
                !pending)
            }
          >
            重置侧聊
          </button>
        </div>
      </header>
      {threadId && (
        <div id={summaryId} className="sidechat-summary" hidden={!summaryOpen || !active}>
          {summaryOpen && (
            <ThreadSummary
              visible={active}
              repository={repository}
              workspace={{ path: workspacePath, name: workspaceName ?? workspacePath }}
              threadId={threadId}
              onAddSource={cannotAdd ? undefined : () => picker.current?.click()}
              attachmentGroups={turns.flatMap((turn) =>
                turn.imageAttachments?.length || turn.fileAttachments?.length
                  ? [{ id: turn.id, images: turn.imageAttachments, files: turn.fileAttachments }]
                  : [],
              )}
              projection={{
                childIds: summary.children,
                sources: { imageCount: 0, mcpServers: summary.servers, fileLabels: summary.files },
              }}
              onOpenChanges={onOpenChanges ?? ignoreChanges}
              onEscape={() => {
                setSummaryOpen(false);
                summaryTrigger.current?.focus({ preventScroll: true });
              }}
            />
          )}
        </div>
      )}
      <div
        ref={transcriptScroll.viewportRef}
        className="sidechat-log"
        role="log"
        aria-label="侧聊记录"
        onScroll={transcriptScroll.onScroll}
        aria-busy={readingHistory || readingEarlier || (pending === "send" && !waitingForAnswer)}
      >
        {active && !projectSelectionPending && (
          <TextSelection
            viewport={viewportRef}
            actions={{
              add: actionsBlocked || replacingInput ? undefined : addQuote,
              confirmLink: isDesktop ? setWebLink : undefined,
            }}
          />
        )}
        {readingHistory && <LoadingSkeleton scene="chat" label="正在读取侧聊记录" />}
        {historyError && (
          <p className="chat-error" role="alert">
            {historyError}
          </p>
        )}
        {(before || (parentThreadId && historyError && !threadId)) && (
          <button
            className="sidechat-earlier"
            type="button"
            disabled={
              !active ||
              Boolean(pending) ||
              readingHistory ||
              readingEarlier ||
              projectSelectionPending
            }
            onClick={() => {
              const id = threadId ?? initialThreadId;
              if (id && !locked.current) void loadHistory(id, before);
            }}
          >
            {readingEarlier
              ? "正在读取…"
              : historyError
                ? "重试读取侧聊记录"
                : "加载更早的侧聊记录"}
          </button>
        )}
        {(parentThreadId ? turns : turns.slice(-SIDE_CHAT_VISIBLE_TURNS)).map((turn) => (
          <div
            className="sidechat-turn"
            key={turn.id}
            ref={turn === turns.at(-1) ? sentBubble.lastTurn : undefined}
          >
            {turn.started !== undefined && (
              <time className="sidechat-time" dateTime={new Date(turn.started).toISOString()}>
                {new Date(turn.started).toLocaleString(locale, {
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
            )}
            <div className="chat-user-message">
              <span className="chat-sr-only">你：</span>
              <UserAttachments images={turn.imageAttachments} files={turn.fileAttachments} />
              {turn.prompt && (
                <p className="chat-prompt" dir="auto">
                  {turn.computerUse && <ComputerIcon />}
                  {turn.prompt}
                </p>
              )}
            </div>
            <div className="sidechat-prompt-tools">
              {turn.started !== undefined && (
                <time>
                  {new Date(turn.started).toLocaleTimeString(locale, {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
              )}
              <CopyAction text={turn.prompt} label="复制消息" />
            </div>
            <AnsweredQuestions items={turn.answeredQuestions} />
            <ComputerApprovalReceipts items={turn.computerApprovalReceipts} />
            {turn.restoredStatus && turn.restoredStatus !== "completed" && (
              <span className="sidechat-turn-status">{notificationTitle(turn.restoredStatus)}</span>
            )}
            {turn.elapsed !== undefined &&
              (turn.retryHistory ? (
                <ConnectionStatus
                  history={turn.retryHistory}
                  duration={formatTurnDuration(turn.elapsed)}
                />
              ) : (
                <span className="sidechat-elapsed">用时 {formatTurnDuration(turn.elapsed)}</span>
              ))}
            {turn.restoredStatus || turn.elapsed !== undefined
              ? (turn.reply ||
                  (!turn.generatedArtifacts?.length &&
                    (!turn.restoredStatus || turn.restoredStatus === "completed"))) && (
                  <AssistantReply
                    speaker="助手："
                    text={turn.reply || "（没有文本回复）"}
                    workspacePath={workspacePath}
                    previewProjectImages={isDesktop && active && !projectSelectionPending}
                    onConfirmWebLink={
                      isDesktop && active && !projectSelectionPending ? setWebLink : undefined
                    }
                  />
                )
              : turn.reply && (
                  <p className="chat-reply-plain" dir="auto">
                    {turn.reply}
                  </p>
                )}
            {turn.generatedArtifacts?.map((artifact) => (
              <GeneratedArtifactPreview key={artifact.itemId} artifact={artifact} />
            ))}
            {(turn.restoredStatus || turn.elapsed !== undefined) && turn.reply && (
              <CopyAction text={turn.reply} label="复制回复" />
            )}
          </div>
        ))}
      </div>
      {readingHistory && <ComposerSkeleton />}
      {questionTurn?.connection && !waitingForAnswer && !approval ? (
        <ConnectionStatus
          connection={questionTurn.connection}
          history={questionTurn.retryHistory}
        />
      ) : (
        <p
          className={
            showingQuestion ? "chat-sr-only" : "chat-working-status sidechat-working-status"
          }
          role="status"
        >
          {waitingForAnswer ? (
            question?.mode === "plan" ? (
              "等待回答计划问题"
            ) : (
              "等待回答问题"
            )
          ) : pending === "send" ? (
            <span className="activity-sweep">{turnStatus.processing}</span>
          ) : pending === "reset" ? (
            "正在重置…"
          ) : null}
        </p>
      )}
      {approval && approvalRequestId ? (
        <ApprovalCard
          key={approval.approvalKey}
          approval={approval}
          editingDraft={hasInput}
          onDecide={async (decision, computerApproval) => {
            const target = activeRequest.current;
            if (
              target?.requestId !== approvalRequestId ||
              target.threadId !== approval.threadId ||
              target.turnId !== approval.turnId
            )
              throw new Error("审批已失效。");
            const answer = {
              workspacePath,
              requestId: approvalRequestId,
              approvalKey: approval.approvalKey,
              threadId: approval.threadId,
              turnId: approval.turnId,
              itemId: approval.itemId,
            };
            if (approval.type === "commandApprovalRequested")
              await decideCommandApproval({
                ...answer,
                decision,
                ...(computerApproval && { computerApproval }),
              });
            else if (decision === "accept" || decision === "decline")
              await decideFileApproval({ ...answer, decision });
          }}
        />
      ) : hostApproval ? (
        <HostApprovalCard key={hostApproval.id} request={hostApproval} editingDraft={hasInput} />
      ) : !question && !readingHistory ? (
        <form
          className="composer-input-area composer-input-row"
          onSubmit={submit}
          aria-label="侧聊消息输入区"
          {...composerDropHandlers(
            cannotAdd,
            attachments.add,
            actionsBlocked || replacingInput ? undefined : addQuote,
          )}
          onPaste={(event) => {
            const files = transferredFiles(event.clipboardData);
            if (!files.length || cannotAdd) return;
            event.preventDefault();
            void attachments.add(files);
          }}
        >
          <ComposerAttachments
            items={attachments.items}
            onRemove={attachments.remove}
            disabled={actionsBlocked}
          />
          {suggestComputer && (
            <button
              type="button"
              className="composer-suggestion"
              disabled={actionsBlocked}
              onMouseDown={(event) => event.preventDefault()}
              onClick={selectComputer}
            >
              <ComputerIcon />
              电脑 · 操控桌面应用和网页
            </button>
          )}
          {computerSelected && (
            <ResourceButton
              copyText="@Computer"
              removeItem={() => setComputerDraft(undefined)}
              type="button"
              className="composer-inline-mention"
              data-kind="computer"
              aria-label="取消电脑操控"
              onClick={() => setComputerDraft(undefined)}
            >
              <ComputerIcon />
              Computer ×
            </ResourceButton>
          )}
          <textarea
            onSelect={(event) => setCaret(event.currentTarget.selectionEnd)}
            onKeyDown={(event) => {
              if (suggestComputer && event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                setDismissed(true);
                return;
              }
              if (
                suggestComputer &&
                !event.nativeEvent.isComposing &&
                (event.key === "Enter" || event.key === "Tab")
              ) {
                event.preventDefault();
                selectComputer();
              }
            }}
            onBeforeInput={(event) => {
              const offset = draft.indexOf("@Computer");
              if (
                computerSelected &&
                event.currentTarget.selectionStart < offset + 9 &&
                event.currentTarget.selectionEnd > offset
              )
                setComputerDraft(undefined);
            }}
            ref={input}
            aria-label="侧聊消息"
            placeholder="问问 CodexBun"
            rows={1}
            aria-invalid={tooLong}
            value={draft}
            onChange={(event) => {
              revision.current++;
              setDismissed(false);
              const value = event.currentTarget.value;
              const { start, end } = changedRange(draft, value, event.currentTarget.selectionEnd);
              const offset = draft.indexOf("@Computer");
              setComputerDraft((current) =>
                current === draft &&
                computerSelected &&
                (end <= offset || start >= offset + 9) &&
                value.includes("@Computer") &&
                value.match(/@computer/giu)?.length === 1
                  ? value
                  : undefined,
              );
              setCaret(event.currentTarget.selectionEnd);
              setDraft(value);
            }}
          />
          {tooLong && (
            <output>
              {draft.length} / {SIDE_CHAT_PROMPT_LIMIT}
            </output>
          )}
          {attachments.error && (
            <Notification type="error" onClose={attachments.dismissError}>
              {attachments.error}
            </Notification>
          )}
          {error && (
            <Notification type="error" onClose={() => setError("")}>
              {error}
            </Notification>
          )}
          {!error && computerBlocked && (
            <Notification type="warning">
              电脑操控已关闭。启用后重试，或取消已选的电脑操控。
            </Notification>
          )}
          {attachments.reading && <LoadingSkeleton scene="control" label="正在读取附件" />}
          <div className="sidechat-actions composer-input-actions">
            <AttachmentFileInput inputRef={picker} disabled={cannotAdd} add={attachments.add} />
            <button
              type="button"
              className="sidechat-add composer-add"
              aria-label="添加图片和文件"
              data-hover-tag="添加图片和文件"
              disabled={cannotAdd}
              onClick={() => picker.current?.click()}
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor">
                <path d="M8 3v10M3 8h10" />
              </svg>
            </button>
            {conversationId ? (
              <ComposerPermissions
                mode={mode}
                allowReadOnly={allowReadOnly}
                scope={scope}
                availability={availability}
                disabled={actionsBlocked}
                saveError={permission.saveError}
                onChange={(mode) => permission.select(mode)}
              />
            ) : (
              <span className="sidechat-access">只读</span>
            )}
            <ComposerModelControls
              inherited={receipt}
              picker={pickerModels}
              disabled={actionsBlocked}
            />
            <button
              type="submit"
              className="sidechat-send composer-action is-send"
              aria-label="发送"
              aria-description={
                computerBlocked ? "电脑操控已关闭。启用后重试，或取消已选的电脑操控。" : undefined
              }
              data-hover-tag="发送"
              disabled={
                actionsBlocked ||
                tooLong ||
                !hasInput ||
                !canSend ||
                computerBlocked ||
                attachments.reading
              }
            >
              <ComposerSendIcon />
            </button>
          </div>
        </form>
      ) : null}
      {questionTurn && question && (
        <div className="plan-questions-slot" hidden={!showingQuestion}>
          <PlanQuestionCard
            key={JSON.stringify([questionTurn.id, question.questionKey])}
            request={question}
            disabled={!showingQuestion || !active || Boolean(projectSelectionPending)}
            onAnswer={async (answers) => {
              const target = activeRequest.current;
              const { threadId, turnId, itemId, questionKey } = question;
              if (
                target?.id !== questionTurn.id ||
                target.threadId !== threadId ||
                target.turnId !== turnId
              )
                throw new Error("问题已失效。");
              await answerPlanQuestion({
                workspacePath,
                requestId: target.requestId,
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
      {webLink && active && !projectSelectionPending && (
        <ExternalWebLinkDialog target={webLink} onClose={() => setWebLink(undefined)} />
      )}
    </section>
  );
}
