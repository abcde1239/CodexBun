import { Notification } from "@renderer/features/app/components/Notification";
import { useState } from "react";
import {
  allowsLocalPathSharing,
  type AgentConfigAction,
} from "@shared/conversation/externalAgents";
import { configureAgents } from "../../services/conversations/externalAgents";
import { AgentAvatar } from "../threads/components/activity/AgentAvatar";
import { externalAgentMessages } from "./locale";
import { useAgents } from "./useAgents";
import "./external.css";

const { settings: messages, experimental, cancel } = externalAgentMessages;

export function ExternalSettingsSection() {
  const data = useAgents();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [checked, check] = useState("");
  const [adding, add] = useState(false);
  async function save(req: AgentConfigAction) {
    if (busy) return;
    setBusy(true);
    setError(false);
    check("");
    try {
      await configureAgents(req);
      if (req.action === "check") check(req.id);
      else add(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="settings-center-section ext-agents">
      <div className="ext-row">
        <h3>
          {messages.title} <span className="ext-badge">{experimental}</span>
        </h3>
        <label className="settings-center-switch">
          <input
            role="switch"
            type="checkbox"
            aria-label={messages.enabled}
            disabled={busy || !data}
            checked={!!data?.enabled}
            onChange={(e) => void save({ action: "toggle", enabled: e.target.checked })}
          />
          <span className="settings-center-switch-track" />
        </label>
      </div>
      {data?.enabled && (
        <>
          {data.profiles.map((p) => (
            <details key={p.id}>
              <summary>
                <AgentAvatar id={p.id} />
                <bdi>{p.name}</bdi>
                <span>
                  {checked === p.id
                    ? messages.connected
                    : `A2A ${p.protocol}${p.streaming ? ` · ${messages.streaming}` : ""}`}
                </span>
              </summary>
              <div className="ext-row">
                <bdi>{p.address}</bdi>
                <button disabled={busy} onClick={() => void save({ action: "check", id: p.id })}>
                  {messages.checkConnection}
                </button>
                <button disabled={busy} onClick={() => void save({ action: "remove", id: p.id })}>
                  {messages.remove}
                </button>
              </div>
              {allowsLocalPathSharing(p.address) && (
                <div className="ext-row">
                  <span>{messages.retainHistory}</span>
                  <label className="settings-center-switch">
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label={`${p.name} · ${messages.retainHistory}`}
                      disabled={busy}
                      checked={!!p.retainHistory}
                      onChange={(e) =>
                        void save({ action: "retainHistory", id: p.id, enabled: e.target.checked })
                      }
                    />
                    <span className="settings-center-switch-track" />
                  </label>
                </div>
              )}
            </details>
          ))}
          {adding ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const fields = new FormData(form);
                void save({
                  action: "add",
                  address: (fields.get("address") as string).trim(),
                  bearer: fields.get("bearer") as string,
                });
                (form.elements.namedItem("bearer") as HTMLInputElement).value = "";
              }}
            >
              <label>
                {messages.serviceAddress}
                <input
                  name="address"
                  type="url"
                  placeholder="https://agent.example.com"
                  required
                  maxLength={512}
                />
              </label>
              <label>
                {messages.accessToken}
                <input
                  type="password"
                  name="bearer"
                  autoComplete="off"
                  required
                  placeholder={messages.bearerPlaceholder}
                  maxLength={2048}
                />
              </label>
              <footer>
                <button type="button" disabled={busy} onClick={() => add(false)}>
                  {cancel}
                </button>
                <button disabled={busy} className="ext-primary">
                  {messages.verifyAndAdd}
                </button>
              </footer>
            </form>
          ) : (
            <button disabled={busy || data.profiles.length >= 8} onClick={() => add(true)}>
              {messages.addAgent}
            </button>
          )}
        </>
      )}
      {error && (
        <Notification type="error" onClose={() => setError(false)}>
          {messages.operationFailed}
        </Notification>
      )}
    </section>
  );
}
