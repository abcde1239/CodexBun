import { Notification } from "@renderer/features/app/components/Notification";
import { locale } from "@codexbun/presentation/locale";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  InboundAction,
  InboundStatus,
  InboundActivity,
} from "@shared/conversation/externalAgents";
import { inboundAgent } from "../../services/conversations/externalAgents";
import { externalAgentMessages } from "./locale";
import "./external.css";
import "./inbound.css";

const { inbound: messages } = externalAgentMessages;
const clock = new Intl.DateTimeFormat(locale, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const calendarClock = new Intl.DateTimeFormat(locale, {
  dateStyle: "medium",
  timeStyle: "medium",
  hour12: false,
});

export function InboundAgentSettings({ workspacePath }: { workspacePath: string }) {
  return <InboundSession key={workspacePath} workspacePath={workspacePath} />;
}

function InboundSession({ workspacePath }: { workspacePath: string }) {
  const [session] = useState(() => crypto.randomUUID());
  const [view, setView] = useState<InboundStatus>({});
  const [busy, setBusy] = useState(true);
  const [recovery, setRecovery] = useState<"attach" | "status">();
  const [error, setError] = useState("");
  const [copiedPeer, setCopiedPeer] = useState<string>();
  const [background, setBackground] = useState(false);
  const [multiTurn, setMultiTurn] = useState(false);
  const [peerName, setPeerName] = useState("");
  const peerField = useId();
  const revision = useRef(0);
  const send = useCallback(async (req: InboundAction) => {
    const version = ++revision.current;
    setBusy(true);
    setError("");
    setCopiedPeer(undefined);
    try {
      const data = await inboundAgent(req);
      if (version !== revision.current) return;
      setView((previous) => ({ ...data, history: data.history ?? previous.history }));
      setRecovery(undefined);
      if (!data.address && req.action === "start") {
        setError(messages.startFailed);
      } else if (data.address && (req.action === "start" || req.action === "attach")) {
        // Options are a fresh opt-in for each listener, not saved settings.
        setBackground(false);
        setMultiTurn(false);
      } else if ((data.address && req.action === "grant") || !data.address) {
        setPeerName("");
      } else if (req.action === "copyPeer" && data.peers?.some((peer) => peer.id === req.id)) {
        setCopiedPeer(req.id);
      }
    } catch {
      if (version !== revision.current) return;
      if (req.action === "attach" || req.action === "start" || req.action === "stop") {
        // The request may have reached the host. Reconcile before allowing another mutation.
        setRecovery("attach");
      } else if (req.action === "status") {
        setRecovery("status");
      } else {
        setError(req.action === "grant" ? messages.grantFailed : messages.operationFailed);
      }
    } finally {
      if (version === revision.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void send({ action: "attach", session, workspacePath });
    return () => {
      revision.current++;
      void inboundAgent({ action: "detach", session }).catch(() => {});
    };
  }, [send, session, workspacePath]);

  const { address, rows = [], history = [], peers = [] } = view;
  useEffect(() => {
    if (!address || busy || recovery) return;
    const version = revision.current;
    let polling = false;
    const timer = setInterval(async () => {
      if (polling || document.hidden) return;
      polling = true;
      try {
        const data = await inboundAgent({ action: "status", session });
        if (version === revision.current) {
          setView((previous) => ({ ...data, history: data.history ?? previous.history }));
        }
      } catch {
        if (version === revision.current) setRecovery("status");
      } finally {
        polling = false;
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [address, busy, recovery, session]);

  const unavailable = busy || !!recovery;
  const optionsDisabled = unavailable || !!address;
  const copiedName = peers.find((peer) => peer.id === copiedPeer)?.name;
  const peerNames = new Map(peers.map((peer) => [peer.id, peer.name]));
  return (
    <section className="settings-center-section ext-agents inbound-settings">
      <div className="ext-row inbound-heading">
        <h3>
          {messages.title} <span className="ext-badge">{messages.experimental}</span>
        </h3>
        <label className="settings-center-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label={messages.title}
            checked={!!address}
            disabled={unavailable}
            onChange={() =>
              void send(
                address
                  ? { action: "stop", session }
                  : { action: "start", session, workspacePath, background, multiTurn },
              )
            }
          />
          <span className="settings-center-switch-track" />
        </label>
      </div>
      <p>{messages.approvalDescription}</p>
      <div className="inbound-options">
        <InboundOption
          title={messages.background}
          description={messages.backgroundDescription}
          checked={address ? !!view.background : background}
          disabled={optionsDisabled}
          onChange={setBackground}
        />
        <InboundOption
          title={messages.multiTurn}
          description={messages.multiTurnDescription}
          checked={address ? !!view.multiTurn : multiTurn}
          disabled={optionsDisabled}
          onChange={setMultiTurn}
        />
      </div>
      {recovery && (
        <div className="ext-row inbound-notice">
          <span role="status">{address ? messages.disconnected : messages.statusUnavailable}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void send(
                recovery === "attach"
                  ? { action: "attach", session, workspacePath }
                  : { action: "status", session },
              )
            }
          >
            {messages.recheck}
          </button>
        </div>
      )}
      {address && (
        <>
          <div className="ext-row inbound-address">
            <span>{messages.localAddress}</span>
            <bdi>{address}</bdi>
          </div>
          <div className="inbound-peers">
            <h4>{messages.authorizedCallers}</h4>
            {peers.length ? (
              <ul className="inbound-peer-list">
                {peers.map(({ id, name }) => (
                  <li key={id} className="ext-row inbound-peer">
                    <bdi>{name}</bdi>
                    <div className="inbound-peer-actions">
                      <button
                        type="button"
                        aria-label={messages.copyToken(name)}
                        disabled={unavailable}
                        onClick={() => void send({ action: "copyPeer", session, id })}
                      >
                        {messages.copy}
                      </button>
                      <button
                        type="button"
                        aria-label={messages.revokeAccess(name)}
                        disabled={unavailable}
                        onClick={() => void send({ action: "revoke", session, id })}
                      >
                        {messages.revoke}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{messages.noCallers}</p>
            )}
            <form
              className="inbound-grant"
              onSubmit={(event) => {
                event.preventDefault();
                const name = peerName.trim();
                if (!unavailable && name) void send({ action: "grant", session, name });
              }}
            >
              <label htmlFor={peerField}>{messages.callerName}</label>
              <input
                id={peerField}
                name="peerName"
                type="text"
                value={peerName}
                disabled={unavailable}
                onChange={(event) => setPeerName(event.target.value)}
              />
              <button type="submit" disabled={unavailable || !peerName.trim()}>
                {messages.grantAccess}
              </button>
            </form>
            <div role="status" className="inbound-copy-status">
              {copiedName && (
                <>
                  {messages.copiedToken.beforeName}
                  <bdi>{copiedName}</bdi>
                  {messages.copiedToken.afterName}
                </>
              )}
            </div>
          </div>
          {!!view.protocolRejections && (
            <p>{messages.protocolRejections(view.protocolRejections)}</p>
          )}
          <InboundLog
            title={messages.currentTasks}
            rows={rows}
            peerNames={peerNames}
            disabled={unavailable}
            cancel={(id) => void send({ action: "cancel", session, id })}
          />
        </>
      )}
      <InboundLog title={messages.taskHistory} rows={history} />
      {error && <Notification type="error">{error}</Notification>}
    </section>
  );
}

function InboundOption({
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const descriptionId = useId();
  return (
    <div className="ext-row inbound-option">
      <span>
        {title}
        <small id={descriptionId}>{description}</small>
      </span>
      <label className="settings-center-switch">
        <input
          type="checkbox"
          role="switch"
          aria-label={title}
          aria-describedby={descriptionId}
          checked={checked}
          disabled={disabled}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span className="settings-center-switch-track" />
      </label>
    </div>
  );
}

function InboundLog({
  title,
  rows,
  peerNames,
  disabled,
  cancel,
}: {
  title: string;
  rows: InboundActivity[];
  peerNames?: ReadonlyMap<string, string>;
  disabled?: boolean;
  cancel?: (id: string) => void;
}) {
  if (!rows.length) return null;
  return (
    <details className="inbound-log">
      <summary>
        <bdi>
          {title} · {rows.length}
        </bdi>
        <span>{messages.states[rows[0].state]}</span>
      </summary>
      <ol>
        {rows.map((row, index) => (
          <li key={row.id}>
            <span>
              {messages.taskNumber(rows.length - index)}
              {peerNames && row.peerId && (
                <bdi>{peerNames.get(row.peerId) ?? messages.unknownCaller}</bdi>
              )}
            </span>
            <time dateTime={new Date(row.startedAt).toISOString()}>
              {(cancel ? clock : calendarClock).format(row.startedAt)}
            </time>
            <span>{messages.states[row.state]}</span>
            {cancel && row.state === "working" && (
              <button type="button" disabled={disabled} onClick={() => cancel(row.id)}>
                {messages.cancelTask}
              </button>
            )}
            {row.state === "failed" && row.failure && (
              <span className="inbound-reason">{messages.failures[row.failure]}</span>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}
