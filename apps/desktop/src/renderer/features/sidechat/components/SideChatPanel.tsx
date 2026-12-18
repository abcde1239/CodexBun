import { turnStatus } from "@renderer/features/threads/locale";
import { ConnectionStatus } from "@renderer/features/threads/components/ConnectionStatus";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { locale } from "@codexbun/presentation/locale";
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
  AttachmentFileInput,
  acceptFileDrop,
  transferredFiles,
} from "@renderer/features/composer/components/attachments/AttachmentFileInput";
import { ComposerAttachments } from "@renderer/features/composer/components/attachments/ComposerAttachments";
import { useComposerAttachments } from "@renderer/features/composer/hooks/useComposerAttachments";
import { UserAttachments } from "@renderer/features/threads/components/messages/UserAttachments";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { useScopedComputerEnabled } from "@renderer/features/composer/hooks/useScopedComputerEnabled";
import type { ExternalWebLink } from "@shared/computer/externalWebLink";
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
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { resetSideChat, sendSideChat } from "@renderer/services/conversations/sidechat";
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
import "./sidechat.css";

type Props = {
  workspacePath: string;
  workspaceName?: string;
  onOpenChanges?: () => void;
  conversationId?: string;
  active?: boolean;
  drafts?: Map<string, string>;
  projectSelectionPending?: boolean;
  onProjectNavigationLock?: (reason: string) => void;
};

function sideChatScope(workspace: string, id?: string) {
  return JSON.stringify([workspace, id]);
}

// Hiding/remounting the panel keeps its state. Only the tab owner knows when its ID is retired.
export function forgetSideChat(workspace: string, id: string, drafts?: Map<string, string>) {
  const scope = sideChatScope(workspace, id);
  opened.delete(scope);
  drafts?.delete(scope);
}

export function SideChatPanel(props: Props) {
  const scope = sideChatScope(props.workspacePath, props.conversationId);
  return <ProjectSideChat key={scope} scope={scope} {...props} />;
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
const ignoreContentChange = () => {};

function ProjectSideChat({
  workspacePath,
  workspaceName,
  onOpenChanges,
  conversationId,
  active = true,
  scope,
  drafts,
  projectSelectionPending,
  onProjectNavigationLock,
}: Props & { scope: string }) {
  const saved = conversationId ? opened.get(scope) : undefined;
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
  const [summary, setSummary] = useState(saved?.summary ?? emptySummary);
  const [summaryOpen, setSummaryOpen] = useState(saved?.summaryOpen ?? false);
  const repository = useSummaryRepository(
    workspacePath,
    active && summaryOpen && threadId && onOpenChanges ? threadId : null,
  );
  const [approvals, setApprovals] = useState<SideChatApproval[]>([]);
  const hostApproval = useHostApprovals().find(
    ({ route }) =>
      !!threadId && route?.workspacePath === workspacePath && route.threadId === threadId,
  );
  const draftKey = conversationId ? scope : workspacePath;
  const [draft, setDraft] = useState(() => drafts?.get(draftKey) ?? "");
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
    if (value.length > SIDE_CHAT_PROMPT_LIMIT) return;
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
  const hasInput = Boolean(draft.trim() || attachments.items.length);
  const revision = useRef(0);
  useLayoutEffect(() => {
    if (draft) drafts?.set(draftKey, draft);
    else drafts?.delete(draftKey);
  }, [draft, drafts, draftKey]);
  useLayoutEffect(() => {
    if (!conversationId) return;
    opened.set(scope, {
      threadId,
      turns: turns.filter((turn) => turn.elapsed !== undefined),
      receipt,
      summary,
      summaryOpen,
    });
    while (opened.size > 48) opened.delete(opened.keys().next().value!);
  }, [conversationId, scope, threadId, turns, receipt, summary, summaryOpen]);
  const [error, setError] = useState("");
  const [webLink, setWebLink] = useState<ExternalWebLink>();
  const [pending, setPending] = useState<"send" | "reset" | null>(null);
  const locked = useRef(false);
  const { operation, activeRequest } = useSideChatProgress({
    workspacePath,
    conversationId,
    lastTurnId: turns.at(-1)?.id ?? 0,
    setThreadId,
    setSummary,
    setApprovals,
    setTurns,
  });
  const transcriptScroll = useTranscriptScroll(turns, 12);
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
  const actionsBlocked = Boolean(projectSelectionPending || pending);
  const cannotAdd = actionsBlocked || attachments.reading;
  const approval = approvals[0];
  const approvalRequestId = activeRequest.current?.requestId;
  const showingQuestion = waitingForAnswer && !(approval && approvalRequestId) && !hostApproval;
  const replacingInput = Boolean((approval && approvalRequestId) || hostApproval || question);
  const input = useRef<HTMLTextAreaElement>(null);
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
      projectSelectionPending ||
      locked.current ||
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
      if (result.threadId) setThreadId(result.threadId);
      if (result.summary) setSummary(result.summary);
      attachments.consume(submitted);
      setReceipt(result.modelDisplay);
      const elapsed = Math.max(0, Date.now() - started);
      setTurns((rows) =>
        rows.slice(-SIDE_CHAT_VISIBLE_TURNS).map((row) =>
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
    } catch (cause) {
      if (id === operation.current) {
        if (revision.current === submittedRevision) setDraft(draft);
        const elapsed = Math.max(0, Date.now() - started);
        setTurns((rows) =>
          rows.flatMap((row) => {
            if (row.id !== id) return [row];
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
    if (projectSelectionPending) return;
    ++operation.current;
    activeRequest.current = null;
    setTurns((rows) => rows.filter((row) => row.elapsed !== undefined));
    const submittedRevision = revision.current;
    locked.current = true;
    setPending("reset");
    setError("");
    try {
      await (conversationId
        ? resetSideChat(workspacePath, conversationId)
        : resetSideChat(workspacePath));
      setTurns([]);
      setReceipt(undefined);
      setThreadId(undefined);
      setSummary(emptySummary);
      setSummaryOpen(false);
      setApprovals([]);
      if (revision.current === submittedRevision) setDraft("");
      attachments.clear();
      transcriptScroll.resumeFollowing();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "侧聊重置失败，请重试。");
    } finally {
      locked.current = false;
      setPending(null);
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
              onContentChange={ignoreContentChange}
              onOpenChanges={onOpenChanges ?? ignoreContentChange}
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
        aria-busy={pending === "send" && !waitingForAnswer}
      >
        {turns.slice(-SIDE_CHAT_VISIBLE_TURNS).map((turn) => (
          <div className="sidechat-turn" key={turn.id}>
            <time className="sidechat-time" dateTime={new Date(turn.started).toISOString()}>
              {new Date(turn.started).toLocaleString(locale, {
                month: "numeric",
                day: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </time>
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
              <time>
                {new Date(turn.started).toLocaleTimeString(locale, {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </time>
              <CopyAction text={turn.prompt} label="复制消息" />
            </div>
            <AnsweredQuestions items={turn.answeredQuestions} />
            <ComputerApprovalReceipts items={turn.computerApprovalReceipts} />
            {turn.elapsed !== undefined && (
              <span className="sidechat-elapsed">用时 {formatTurnDuration(turn.elapsed)}</span>
            )}
            {turn.elapsed !== undefined
              ? (turn.reply || !turn.generatedArtifacts?.length) && (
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
            {turn.elapsed !== undefined && turn.reply && (
              <CopyAction text={turn.reply} label="复制回复" />
            )}
          </div>
        ))}
      </div>
      {questionTurn?.connection && !waitingForAnswer && !approval ? (
        <ConnectionStatus connection={questionTurn.connection} />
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
      ) : !question ? (
        <form
          className="composer-input-area composer-input-row"
          onSubmit={submit}
          aria-label="侧聊消息输入区"
          onDragOver={(event) => acceptFileDrop(event, cannotAdd)}
          onDrop={(event) => {
            const files = transferredFiles(event.dataTransfer);
            if (!files.length) return;
            event.preventDefault();
            if (!cannotAdd) void attachments.add(files);
          }}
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
            <button
              type="button"
              className="composer-inline-mention"
              data-kind="computer"
              aria-label="取消电脑操控"
              onClick={() => setComputerDraft(undefined)}
            >
              <ComputerIcon />
              Computer ×
            </button>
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
            maxLength={SIDE_CHAT_PROMPT_LIMIT}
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
          {(error || attachments.error || computerBlocked) && (
            <p className="chat-error" role="alert">
              {attachments.error || error || "电脑操控已关闭。启用后重试，或取消已选的电脑操控。"}
            </p>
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
              data-hover-tag="发送"
              disabled={
                actionsBlocked || !hasInput || !canSend || computerBlocked || attachments.reading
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
