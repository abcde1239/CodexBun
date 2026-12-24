import { Notification } from "@renderer/features/app/components/Notification";
import { useLayoutEffect, useRef, useState } from "react";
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

function TaskHistory({ task, active, blocked = false, main, onReturn }: Props) {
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
  return (
    <section
      className="sidechat a2a-task-panel"
      data-main={main || undefined}
      aria-label={messages.ariaLabel}
    >
      <div className="a2a-task-heading">
        {onReturn && (
          <button type="button" disabled={!active || blocked} onClick={onReturn}>
            {messages.returnToParent}
          </button>
        )}
        {matching && <AgentAvatar id={matching.profileId} />}
        <h2>
          <bdi>{matching?.name ?? name}</bdi>
        </h2>
        <span className="sidechat-access" role="status">
          A2A
          {detail
            ? ` · ${detail.historical ? messages.savedStatus(externalTaskStatus(detail)) : externalTaskStatus(detail)}`
            : ""}
        </span>
      </div>
      {main && history ? (
        <details className="a2a-task-history-toggle">
          <summary>
            {messages.history} · {group.length}
          </summary>
          {history}
        </details>
      ) : (
        history
      )}
      <TaskDetail
        key={delegationId}
        scope={scope}
        delegationId={delegationId}
        row={detail}
        profile={profile}
        phase={phase}
        disabled={!active || blocked}
        onContinuation={select}
      />
    </section>
  );
}

function TaskDetail({
  scope,
  delegationId,
  row,
  profile,
  phase,
  disabled: inactive,
  onContinuation,
}: {
  scope: AgentScope;
  delegationId: string;
  row?: AgentRow;
  profile?: AgentProfile;
  phase: ReturnType<typeof useExternalRows>["phase"];
  disabled: boolean;
  onContinuation: (id: string) => void;
}) {
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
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

  return (
    <>
      <div
        className="sidechat-log a2a-task-content"
        ref={log}
        onScroll={(event) => {
          const node = event.currentTarget;
          following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
        }}
      >
        {phase === "loading" ? (
          <LoadingSkeleton scene="chat" label={messages.loading} />
        ) : !row ? (
          <p role="status">{messages[phase]}</p>
        ) : (
          <>
            {saved && <p className="sidechat-access">{messages.savedExcerpt}</p>}
            {!!earlier?.length && (
              <section className="a2a-earlier" aria-label={messages.earlier}>
                <p className="sidechat-access">{messages.earlier}</p>
                {earlier.map((turn, index) => (
                  <div className="sidechat-turn" key={index}>
                    {turn.task && <TaskPrompt text={turn.task} />}
                    {turn.answer && <TaskOutput text={turn.answer} />}
                    {turn.partial && <p className="sidechat-access">{messages.partialResult}</p>}
                  </div>
                ))}
              </section>
            )}
            {prompt && (
              <div className="sidechat-turn">
                <TaskPrompt text={prompt} />
                {savedPrompt && !saved && (
                  <p className="a2a-saved-prompt sidechat-access">{messages.savedPrompt}</p>
                )}
              </div>
            )}
            {output && <TaskOutput text={output} />}
            {!hideRecoveredContent && row.result?.truncated && (
              <p className="sidechat-access">{messages.partialResult}</p>
            )}
            {!saved && row.state === "waiting-auth" && <p>{messages.waitingAuth}</p>}
          </>
        )}
        {error && (
          <Notification type="error" onClose={() => setError(false)}>
            {messages.operationUnconfirmed}
          </Notification>
        )}
      </div>
      {row && (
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
      )}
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
}

function TaskPrompt({ text }: { text: string }) {
  return (
    <div className="chat-user-message">
      <p className="chat-prompt" dir="auto">
        {text}
      </p>
    </div>
  );
}

function TaskOutput({ text }: { text: string }) {
  return (
    <div className="a2a-task-output chat-reply">
      <MessageMarkdown text={text} previewOnly />
    </div>
  );
}
