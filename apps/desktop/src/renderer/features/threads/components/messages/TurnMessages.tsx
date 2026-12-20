import type { ComposerResourceReference } from "@renderer/services/composer/composerResources";
import { classifyTurnFailure, turnFailureHints } from "@shared/conversation/turnFailureKind";
import { Fragment, memo, useId, useLayoutEffect, useState, useMemo } from "react";
import { ConnectionStatus, RetryReasons } from "../ConnectionStatus";
import { McpOwner } from "../activity/McpResource";
import { CopyAction } from "@renderer/features/projectTools/components/CopyAction";
import { AssistantReply } from "@renderer/features/messages/components/AssistantReply";
import { ToolDetail } from "../activity/ToolDetail";
import { SupplementMessage, UserMessage } from "./UserMessage";
import { ComputerApprovalReceipts } from "../approvals/ComputerApprovalReceipts";
import { AnsweredQuestions } from "../approvals/AnsweredQuestions";
import { UserAttachments } from "./UserAttachments";
import { CollabActivity } from "../activity/CollabActivity";
import { GeneratedArtifactPreview } from "@renderer/features/messages/components/GeneratedArtifactPreview";
import { WebSearchGroup } from "../activity/WebSearchGroup";
import { CommandGroup } from "../activity/CommandGroup";
import { ComputerStepGroup } from "../activity/ComputerStepGroup";
import {
  completedReplies,
  foldDuration,
  turnActivityRows,
  turnDuration,
} from "../../utils/turnActivity";
import "../activity/turn-activity.css";
import { formatTurnDuration } from "../../utils/formatTurnDuration";
import { isTurnActivityBlocked } from "../../utils/turnStatus";
import { isEditablePrompt, type ChatState } from "../../state/chatState";
import { readTurnCheck } from "../../state/threadChecks";
import type { MessageLinkActions } from "@renderer/features/messages/components/MessageMarkdown";

type ActivityRow = ReturnType<typeof turnActivityRows>[number]["item"];

function rowKey(item: ActivityRow, index: number) {
  return item.kind === "commandGroup"
    ? `command:${item.items[0].itemId}`
    : `${item.kind === "reply" && item.plan ? "plan" : item.kind}:${item.itemId ?? index}`;
}

export const TurnMessages = memo(function TurnMessages({
  turn,
  checkChanges,
  revealCommandId,
  workspacePath,
  onOpenProjectFile,
  onConfirmWebLink,
  previewProjectImages,
  projectFilesEnabled,
  editMessage,
  editFailedPrompt,
  onImplementPlan,
}: {
  turn: ChatState["turns"][number];
  checkChanges?: ReadonlySet<string>;
  revealCommandId?: string;
  projectFilesEnabled?: boolean;
  editMessage?: (
    turnId: string,
    text: string,
    references?: ComposerResourceReference[],
  ) => Promise<boolean>;
  editFailedPrompt?: (text: string, references?: ComposerResourceReference[]) => Promise<boolean>;
  onImplementPlan?: (text: string) => void;
} & MessageLinkActions) {
  const { turnId, threadId } = turn;
  const turnOwner = useMemo(
    () => (workspacePath && threadId && turnId ? { workspacePath, threadId, turnId } : null),
    [workspacePath, threadId, turnId],
  );
  const edit =
    editMessage && turnId && threadId && isEditablePrompt(turn, threadId)
      ? (text: string, refs?: ComposerResourceReference[]) =>
          refs?.length ? editMessage(turnId, text, refs) : editMessage(turnId, text)
      : undefined;
  const messageKey = JSON.stringify([workspacePath, turn.threadId, turnId ?? turn.requestId]);
  const motionBlocked = isTurnActivityBlocked(turn);
  const rows = turnActivityRows(turn);
  const lastComputerGroup = rows.findLast(({ item }) => item.kind === "computerStepGroup")?.item;
  const latestComputerStepId =
    lastComputerGroup?.kind === "computerStepGroup"
      ? lastComputerGroup.items.at(-1)?.itemId
      : undefined;
  // Keep preceding commentary in place. For old, phase-less turns use the last reply once settled.
  const finalAnswer = rows.findIndex(
    ({ item }) => item.kind === "reply" && item.phase === "final_answer",
  );
  const beforeReply =
    finalAnswer >= 0 || turn.status === "pending"
      ? finalAnswer
      : rows.findLastIndex(({ item }) => item.kind === "reply" && item.phase !== "commentary");
  const receiptIndex =
    beforeReply >= 0 ? beforeReply : rows.findLastIndex(({ item }) => item.kind !== "followUp") + 1;
  const turnReceipts = (
    <Fragment key="turn-receipts">
      <AnsweredQuestions items={turn.answeredQuestions} />
      <ComputerApprovalReceipts items={turn.computerApprovalReceipts} />
    </Fragment>
  );
  const copyableReplies = completedReplies(turn);
  const legacyMultipart = copyableReplies.length > 1 && copyableReplies[0].phase === undefined;
  const [startedPending] = useState(() => turn.status === "pending");
  // Undefined means a historical disclosure has never been opened. Keep the subtree
  // after the first reveal so nested details, selection and focus survive re-closing.
  const [expanded, setExpanded] = useState<boolean>();
  const [focusedRow, setFocusedRow] = useState<string>();
  const focusNeedsReveal = rows.some(
    ({ item, fold, index }) => fold && rowKey(item, index) === focusedRow,
  );
  const commandNeedsReveal =
    revealCommandId !== undefined &&
    rows.some(
      ({ item, fold }) =>
        fold &&
        item.kind === "commandGroup" &&
        item.items.some(
          (command) => command.kind === "command" && command.itemId === revealCommandId,
        ),
    );
  const keepRevealed = focusNeedsReveal || commandNeedsReveal;
  const revealed = !!expanded || keepRevealed;
  useLayoutEffect(() => {
    if (keepRevealed) setExpanded(true);
  }, [keepRevealed]);
  const disclosureId = useId();
  const firstFold = rows.findIndex(({ fold }) => fold);
  const duration = turnDuration(turn);
  const retries = turn.status !== "pending" ? turn.retryHistory : undefined;
  const controls = rows
    .flatMap(({ fold }, index) => (fold ? [`${disclosureId}-${index}`] : []))
    .concat(retries && firstFold >= 0 ? [`${disclosureId}-retries`] : [])
    .join(" ");
  return (
    <McpOwner.Provider value={turnOwner}>
      <h3 className="chat-sr-only">你</h3>
      <UserMessage
        key={messageKey}
        messageKey={messageKey}
        text={turn.prompt}
        computerTask={turn.computerTask}
        themeTask={turn.themeTask}
        resourceLabels={turn.resourceLabels}
        workspacePath={workspacePath}
        projectFilesEnabled={projectFilesEnabled}
        startedAtMs={turn.startedAtMs}
        edit={edit ?? editFailedPrompt}
      >
        {turn.imageAttachments?.length || turn.fileAttachments?.length ? (
          <UserAttachments
            images={turn.imageAttachments}
            files={turn.fileAttachments}
            workspacePath={workspacePath}
            threadId={threadId}
            turnId={turnId}
          />
        ) : turn.imageCount ? (
          <span className="chat-image-count">已附 {turn.imageCount} 张图片</span>
        ) : undefined}
      </UserMessage>
      <h3 className="chat-sr-only">Codex</h3>
      {retries && firstFold < 0 && (
        <ConnectionStatus
          history={retries}
          duration={
            turn.status === "completed" && duration !== undefined
              ? foldDuration(duration)
              : undefined
          }
        />
      )}
      {rows
        .flatMap(({ item, fold, motion, index: activityIndex }, index) => {
          const key = rowKey(item, activityIndex);
          const receipts = index === receiptIndex && turnReceipts;
          if (item.kind === "followUp") {
            const { input } = item;
            return [
              receipts,
              <SupplementMessage
                key={key}
                text={input.prompt}
                resourceLabels={input.resourceLabels}
                workspacePath={workspacePath}
                imageCount={input.imageAttachments?.length ? 0 : input.imageCount}
              >
                <UserAttachments
                  images={input.imageAttachments}
                  files={input.fileAttachments}
                  workspacePath={workspacePath}
                  threadId={threadId}
                  turnId={turnId}
                />
              </SupplementMessage>,
            ];
          }
          const content =
            item.kind === "webSearchGroup" ? (
              <WebSearchGroup items={item.items} motionBlocked={motionBlocked} />
            ) : item.kind === "computerStepGroup" ? (
              <ComputerStepGroup
                items={item.items}
                turnPending={turn.status === "pending"}
                latestComputerStepId={latestComputerStepId}
                motionBlocked={motionBlocked}
                owner={turnOwner}
              />
            ) : item.kind === "toolDetail" ? (
              <ToolDetail item={item} pending={turn.status === "pending"} owner={turnOwner} />
            ) : item.kind === "generatedArtifact" ? (
              <GeneratedArtifactPreview artifact={item.artifact} />
            ) : item.kind === "contextCompaction" ? (
              <div
                className="context-compaction-row"
                data-status={
                  item.status === "running" && turn.status !== "pending" ? "unknown" : item.status
                }
              >
                <svg aria-hidden="true" viewBox="0 0 16 16" fill="none">
                  <path d="M6 2H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2m4-12h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2M5 6h6M5 9h4" />
                </svg>
                <span>
                  {item.status === "completed"
                    ? "压缩上下文已完成"
                    : item.status === "running" && turn.status === "pending"
                      ? "正在压缩上下文 · 可能需要几分钟"
                      : "上下文压缩结果未知"}
                </span>
              </div>
            ) : item.kind === "collabActivity" ? (
              <CollabActivity item={item} turnPending={turn.status === "pending"} />
            ) : item.kind === "commandGroup" ? (
              fold && !startedPending && expanded === undefined && !revealed ? null : (
                <CommandGroup
                  items={item.items}
                  turnPending={turn.status === "pending"}
                  motionBlocked={motionBlocked}
                  readCheck={(command) => readTurnCheck(turn, command, checkChanges)}
                />
              )
            ) : (
              <AssistantReply
                text={item.plan ? `### 建议计划\n\n${item.text}` : item.text}
                workspacePath={workspacePath}
                cacheSettled={turn.status !== "pending"}
                onOpenProjectFile={onOpenProjectFile}
                onConfirmWebLink={onConfirmWebLink}
                previewProjectImages={previewProjectImages}
              >
                {item.final &&
                  item.text &&
                  (item.plan ||
                    (legacyMultipart && copyableReplies.includes(item)) ||
                    (turn.status !== "completed" && item.phase !== "commentary")) && (
                    <div className="chat-turn-actions">
                      {item.plan && onImplementPlan && turn.status === "completed" && (
                        <button
                          className="plan-implement-action"
                          type="button"
                          onClick={() => onImplementPlan(item.text)}
                        >
                          按此计划执行
                        </button>
                      )}
                      <CopyAction
                        text={item.text}
                        label={item.plan ? "复制计划" : "复制这条回复"}
                      />
                    </div>
                  )}
              </AssistantReply>
            );
          return [
            receipts,
            index === firstFold && (
              <button
                key="turn-disclosure"
                type="button"
                className="chat-turn-fold-toggle"
                data-fold-enter={startedPending ? "" : undefined}
                aria-expanded={revealed}
                aria-controls={controls}
                onClick={() => setExpanded((open) => !open)}
              >
                {duration === undefined ? "回合活动" : `用时 ${foldDuration(duration)}`}
                <svg
                  className="chat-turn-fold-chevron"
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  fill="none"
                >
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </button>
            ),
            index === firstFold && retries && (
              <div
                key="retry-history"
                id={`${disclosureId}-retries`}
                hidden={!revealed}
                className="retry-history"
              >
                重新连接 {retries.total} 次
                <RetryReasons history={retries} />
              </div>
            ),
            <div
              key={key}
              className="chat-turn-fold-row"
              id={fold ? `${disclosureId}-${index}` : undefined}
              data-fold-motion={motion ? "" : undefined}
              data-activity-motion-blocked={motionBlocked ? "" : undefined}
              hidden={fold && !revealed}
              onFocusCapture={turn.status === "pending" ? () => setFocusedRow(key) : undefined}
              onBlurCapture={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  setFocusedRow((current) => (current === key ? undefined : current));
              }}
            >
              {content}
            </div>,
          ];
        })
        .concat(receiptIndex === rows.length && turnReceipts)}
    </McpOwner.Provider>
  );
});

export function TurnFailure({
  turn,
  queued,
}: {
  turn: ChatState["turns"][number];
  queued: boolean;
}) {
  const title = turn.computerTask ? "电脑操控未完成" : "未能完成回复";
  const reason = turn.error?.trim();
  const kind = !turn.computerTask && (turn.failureKind ?? classifyTurnFailure(reason ?? ""));
  const duration = turnDuration(turn);
  return (
    <>
      <div role="alert" aria-label={reason ? title : undefined} className="chat-turn-error">
        <svg
          viewBox="0 0 16 16"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
        >
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 4.8v3.8M8 11v.1" />
        </svg>
        <div>
          {!reason && <p className="chat-turn-error-title">{title}</p>}
          {reason && <p>{reason}</p>}
          {kind && turnFailureHints[kind] && (
            <p className="chat-turn-error-hint">{turnFailureHints[kind]}</p>
          )}
          {(turn.imageCount || turn.fileAttachments?.length) && !queued && (
            <p>如需重发，请检查草稿中的附件。</p>
          )}
        </div>
      </div>
      {duration !== undefined && (
        <p className="chat-turn-duration">用时 {formatTurnDuration(duration)}</p>
      )}
    </>
  );
}
