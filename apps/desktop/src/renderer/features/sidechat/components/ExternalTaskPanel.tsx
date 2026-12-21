import { Notification } from "@renderer/features/app/components/Notification";
import { useRef, useState } from "react";
import { agentTask } from "@renderer/services/conversations/externalAgents";
import {
  externalTaskPending,
  externalTaskStatus,
  useExternalRows,
  type ExternalTaskRoute,
} from "@renderer/features/externalAgents/ExternalChildren";
import { DelegateDialog } from "@renderer/features/externalAgents/DelegateDialog";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { AgentAvatar } from "@renderer/features/threads/components/activity/AgentAvatar";
import { externalTaskPanelMessages as messages } from "./ExternalTaskPanel.locale";
import "./sidechat.css";

export function ExternalTaskPanel({
  task,
  active,
  blocked,
}: {
  task: ExternalTaskRoute;
  active: boolean;
  blocked?: boolean;
}) {
  const { scope, delegationId, name } = task;
  const { settings, rows, phase } = useExternalRows(
    scope.workspacePath,
    scope.parentThreadId,
    true,
    active,
    delegationId,
  );
  const row = rows.find((item) => item.delegationId === delegationId);
  const profile = settings?.profiles.find((item) => item.id === row?.profileId);
  const [continuing, setContinuing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);
  const continuationAllowed = row?.canContinue && row.state !== "waiting-auth";
  const disabled = !active || blocked || busy;
  const running = row?.state === "running";
  const pending = row && externalTaskPending(row);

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
    <section className="sidechat a2a-task-panel" aria-label={messages.ariaLabel}>
      <div className="a2a-task-heading">
        {row && <AgentAvatar id={row.profileId} />}
        <h2>
          <bdi>{row?.name ?? name}</bdi>
        </h2>
        <span className="sidechat-access" role="status">
          A2A{row ? ` · ${externalTaskStatus(row)}` : ""}
        </span>
      </div>
      <div className="sidechat-log a2a-task-content">
        {phase === "loading" ? (
          <LoadingSkeleton scene="chat" label={messages.loading} />
        ) : !row ? (
          <p role="status">{messages[phase]}</p>
        ) : (
          <>
            {(row.recovered || row.task) && (
              <div className="sidechat-turn">
                <div className="chat-user-message">
                  <p className="chat-prompt" dir="auto">
                    {row.recovered ? messages.recoveredTask : row.task}
                  </p>
                </div>
              </div>
            )}
            {(row.result?.text || row.preview) && (
              <p className="a2a-task-output" dir="auto">
                {row.result?.text || row.preview}
                {row.result?.truncated ? "…" : ""}
              </p>
            )}
            {row.state === "waiting-auth" && <p>{messages.waitingAuth}</p>}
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
          {pending && row.canCheck && (
            <button type="button" disabled={disabled} onClick={() => void control("get")}>
              {messages.check}
            </button>
          )}
          {pending && !row.recovered && (running || row.canCheck) && !row.cancelRequested && (
            <button type="button" disabled={disabled} onClick={() => void control("cancel")}>
              {messages.stop}
            </button>
          )}
          {profile && continuationAllowed && (
            <button type="button" disabled={disabled} onClick={() => setContinuing(true)}>
              {row.state === "waiting-input" ? messages.additionalInput : messages.continue}
            </button>
          )}
        </footer>
      )}
      {!disabled && continuing && continuationAllowed && profile && (
        <DelegateDialog
          scope={scope}
          profile={profile}
          previousId={delegationId}
          initial=""
          onClose={() => setContinuing(false)}
        />
      )}
    </section>
  );
}
