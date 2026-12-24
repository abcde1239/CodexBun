import { UserMessage } from "@renderer/features/threads/components/messages/UserMessage";
import { Notification } from "@renderer/features/app/components/Notification";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import type { AgentProfile, AgentRow, AgentScope } from "@shared/conversation/externalAgents";
import { agentTask } from "@renderer/services/conversations/externalAgents";
import {
  externalTaskGroups,
  externalTaskPending,
  ExternalTaskRows,
  externalTaskStatus,
  useExternalRows,
  type ExternalTaskRoute,
} from "@renderer/features/externalAgents/ExternalChildren";
import { InlineDelegationComposer } from "@renderer/features/externalAgents/DelegateDialog";
import { selectionSnapshot } from "@renderer/interactions/selection/selectionSnapshot";
import { MessageMarkdown } from "@renderer/features/messages/components/MessageMarkdown";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { AgentAvatar } from "@renderer/features/threads/components/activity/AgentAvatar";
import { externalTaskPanelMessages as messages } from "./ExternalTaskPanel.locale";
import "./sidechat.css";

type Props = {
  task: ExternalTaskRoute;
  active: boolean;
  blocked?: boolean;
  main?: boolean;
  onReturn?: () => void;
  onUseAnswer?: (text: string) => boolean;
};

export function ExternalTaskPanel(props: Props) {
  const { scope, delegationId } = props.task;
  return (
    <TaskHistory
      key={JSON.stringify([scope.workspacePath, scope.parentThreadId, delegationId])}
      {...props}
    />
  );
}

function TaskHistory({ task, active, blocked = false, main, onReturn, onUseAnswer }: Props) {
  const { scope, delegationId: originalId, name } = task;
  const [delegationId, select] = useState(originalId);
  const { settings, rows, phase, detail } = useExternalRows(
    scope.workspacePath,
    scope.parentThreadId,
    true,
    active,
    delegationId,
  );
  const matching = rows.find((row) => row.delegationId === delegationId);
  const group = externalTaskGroups(rows).find((group) =>
    group.some((row) => row.delegationId === (matching ? delegationId : originalId)),
  );
  const profile = settings?.profiles.find((item) => item.id === detail?.profileId);
  const history = group && group.length > 1 && (
    <nav className="a2a-task-history" aria-label={messages.history}>
      {!main && <span className="sidechat-access">{messages.history}</span>}
      <ExternalTaskRows
        groups={[
          group.map((row) =>
            row.recovered && row.savedExcerpt !== true && row.task
              ? { ...row, task: undefined }
              : row,
          ),
        ]}
        history
        selected={delegationId}
        disabled={!active || blocked}
        onSelect={(row) => select(row.delegationId)}
      />
    </nav>
  );
  const status =
    detail &&
    (detail.historical
      ? messages.savedStatus(externalTaskStatus(detail))
      : externalTaskStatus(detail));
  const title = <bdi>{matching?.name ?? name}</bdi>;
  return (
    <section
      className={main ? "a2a-task-panel a2a-main" : "sidechat a2a-task-panel"}
      data-main={main || undefined}
      aria-label={messages.ariaLabel}
    >
      {!main && (
        <>
          <div className="a2a-task-heading">
            {matching && <AgentAvatar id={matching.profileId} />}
            <h2>{title}</h2>
            <span className="sidechat-access" role="status">
              A2A{status && ` · ${status}`}
            </span>
          </div>
          {history}
        </>
      )}
      <TaskDetail
        key={delegationId}
        header={main ? { title, history, status, onReturn } : undefined}
        scope={scope}
        delegationId={delegationId}
        row={detail}
        profile={profile}
        phase={phase}
        disabled={!active || blocked}
        onContinuation={select}
        onUseAnswer={onUseAnswer}
      />
    </section>
  );
}

export function ParentBackIcon({ label }: { label: string }) {
  return (
    <>
      <svg
        aria-hidden="true"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      >
        <path d="M20 12H4m7-7-7 7 7 7" />
      </svg>
      <span className="chat-sr-only">{label}</span>
    </>
  );
}

function TaskDetail({
  header,
  scope,
  delegationId,
  row,
  profile,
  phase,
  disabled: inactive,
  onContinuation,
  onUseAnswer,
}: {
  header?: { title: ReactNode; history: ReactNode; status?: string; onReturn?: () => void };
  scope: AgentScope;
  delegationId: string;
  row?: AgentRow;
  profile?: AgentProfile;
  phase: ReturnType<typeof useExternalRows>["phase"];
  disabled: boolean;
  onContinuation: (id: string) => void;
  onUseAnswer?: Props["onUseAnswer"];
}) {
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const answer = useRef<HTMLDivElement>(null);
  const [draftError, setDraftError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);
  const saved = row?.historical === true;
  const hideRecoveredContent = row?.recovered && !saved;
  const continuationAllowed =
    row?.canContinue && !row.recovered && !saved && row.state !== "waiting-auth";
  const disabled = inactive || busy;
  const running = !saved && row?.state === "running";
  const pending = row && externalTaskPending(row);
  const savedPrompt = row?.savedExcerpt === true && row.task;
  const prompt = savedPrompt || (row?.recovered ? messages.recoveredTask : row?.task);
  const output = hideRecoveredContent ? undefined : row?.result?.text || row?.preview;
  const earlier = hideRecoveredContent ? undefined : row?.earlier;
  // Saved excerpts are readable, but only confirmed results can enter the parent draft.
  const answerText =
    row && !saved && !row.recovered && !row.unverified && row.result?.text.trim()
      ? row.result.text
      : undefined;

  function followTail() {
    const node = log.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }
  useLayoutEffect(followTail, [row]);

  async function control(action: "get" | "cancel" | "forget") {
    if (inFlight.current || disabled) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    try {
      await agentTask({ ...scope, action, id: delegationId });
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const promptBubble = (text: string, key: number | "current") =>
    header ? (
      <UserMessage messageKey={`a2a:${delegationId}:${key}`} text={text} />
    ) : (
      <p className="chat-prompt" dir="auto">
        {text}
      </p>
    );
  const actions = row && (
    <footer className="a2a-task-actions">
      {!running && (
        <button type="button" disabled={disabled} onClick={() => void control("forget")}>
          {messages.removeRecord}
        </button>
      )}
      {(pending || (saved && row.recovered)) && row.canCheck && (
        <button type="button" disabled={disabled} onClick={() => void control("get")}>
          {messages.check}
        </button>
      )}
      {pending &&
        !saved &&
        !row.recovered &&
        !row.unverified &&
        (running || row.canCheck) &&
        !row.cancelRequested && (
          <button type="button" disabled={disabled} onClick={() => void control("cancel")}>
            {messages.stop}
          </button>
        )}
    </footer>
  );
  const content = (
    <>
      <div
        className={header ? "chat-transcript a2a-task-content" : "sidechat-log a2a-task-content"}
        ref={log}
        onScroll={(event) => {
          const node = event.currentTarget;
          following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
        }}
      >
        <div className={header ? "chat-column" : "sidechat-log-body"}>
          {phase === "loading" ? (
            <LoadingSkeleton scene="chat" label={messages.loading} />
          ) : !row ? (
            <p role="status">{messages[phase]}</p>
          ) : (
            <>
              {saved && <p className="sidechat-access">{messages.savedExcerpt}</p>}
              {!!earlier?.length && (
                <section
                  className={header ? "a2a-main-earlier" : "a2a-earlier"}
                  aria-label={messages.earlier}
                >
                  {!header && <p className="sidechat-access">{messages.earlier}</p>}
                  {earlier.map((turn, index) => (
                    <div className={header ? "chat-turn" : "sidechat-turn"} key={index}>
                      {turn.task && promptBubble(turn.task, index)}
                      {turn.answer && <TaskOutput text={turn.answer} />}
                      {turn.partial && <p className="sidechat-access">{messages.partialResult}</p>}
                    </div>
                  ))}
                </section>
              )}
              <div className={header ? "chat-turn" : "sidechat-turn"}>
                {prompt && (
                  <>
                    {promptBubble(prompt, "current")}
                    {savedPrompt && !saved && (
                      <p className="a2a-saved-prompt sidechat-access">{messages.savedPrompt}</p>
                    )}
                  </>
                )}
                {output && <TaskOutput text={output} ref={answer} />}
                {!hideRecoveredContent && row.result?.truncated && (
                  <p className="sidechat-access">{messages.partialResult}</p>
                )}
                {onUseAnswer && answerText && (
                  <div className="a2a-task-actions">
                    <button
                      type="button"
                      disabled={disabled}
                      onMouseDown={(event) => {
                        if (answer.current && selectionSnapshot(answer.current))
                          event.preventDefault();
                      }}
                      onClick={() => {
                        if (disabled || !answer.current) return;
                        const text = selectionSnapshot(answer.current)?.text ?? answerText;
                        if (!onUseAnswer(text)) setDraftError(true);
                      }}
                    >
                      {messages.addToParentDraft}
                    </button>
                  </div>
                )}
                {header &&
                  pending &&
                  !saved &&
                  !row.recovered &&
                  row.state !== "waiting-auth" &&
                  row.state !== "waiting-input" && (
                    <p className="chat-status" role="status">
                      {externalTaskStatus(row)}
                    </p>
                  )}
                {!saved && row.state === "waiting-auth" && <p>{messages.waitingAuth}</p>}
              </div>
            </>
          )}
        </div>
        {draftError && (
          <Notification type="warning" onClose={() => setDraftError(false)}>
            {messages.parentDraftUnavailable}
          </Notification>
        )}
        {error && (
          <Notification type="error" onClose={() => setError(false)}>
            {messages.operationUnconfirmed}
          </Notification>
        )}
      </div>
      {!header && actions}
      {continuationAllowed && profile && (
        <InlineDelegationComposer
          scope={scope}
          profile={profile}
          previousId={delegationId}
          label={row.state === "waiting-input" ? messages.additionalInput : messages.continue}
          disabled={disabled}
          onSent={(id) => {
            following.current = true;
            if (id && id !== delegationId) onContinuation(id);
            else followTail();
          }}
        />
      )}
    </>
  );
  if (!header) return content;
  return (
    <>
      <header className="project-bar">
        {header.onReturn && (
          <button
            type="button"
            className="project-tools-toggle"
            disabled={inactive}
            title={messages.returnToParent}
            onClick={header.onReturn}
          >
            <ParentBackIcon label={messages.returnToParent} />
          </button>
        )}
        <h1 className="workspace-title" dir="auto">
          {header.title}
        </h1>
        <div className="project-bar-actions">
          {(row || header.history) && (
            <details
              className="a2a-task-history-toggle"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  event.currentTarget.open = false;
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector("summary")?.focus();
                }
              }}
            >
              <summary aria-label={messages.ariaLabel} title={messages.ariaLabel}>
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <circle cx="5" cy="12" r="1.7" />
                  <circle cx="12" cy="12" r="1.7" />
                  <circle cx="19" cy="12" r="1.7" />
                </svg>
              </summary>
              <div className="a2a-task-menu">
                <span className="sidechat-access" role="status">
                  A2A · {header.status}
                </span>
                {header.history}
                {actions}
              </div>
            </details>
          )}
        </div>
      </header>
      <div className="turn-workbench" data-review-open="false">
        <section className="chat" data-established-thread="true">
          {content}
        </section>
      </div>
    </>
  );
}

function TaskOutput({ text, ref }: { text: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div className="a2a-task-output chat-reply" ref={ref}>
      <MessageMarkdown text={text} previewOnly />
    </div>
  );
}
