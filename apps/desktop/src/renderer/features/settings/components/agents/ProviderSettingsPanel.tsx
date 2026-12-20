import { ProviderUsage } from "./ProviderUsage";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelect } from "../controls/SettingsSelect";
import { useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { ProviderSettings } from "@shared/settings/providerSettings";

export function ProviderSettingsPanel({
  workspacePath,
  headingId,
  detected,
  settings,
  managed,
  onUpdate,
  onSwitch,
}: {
  workspacePath?: string;
  headingId: string;
  detected: boolean;
  settings: ProviderSettings;
  managed: boolean;
  onUpdate: (settings: ProviderSettings) => void;
  onSwitch: () => Promise<void>;
}) {
  const [showUsage, setShowUsage] = useState(false);
  const [adding, setAdding] = useState(false);
  const [found, setFound] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState("");
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    try {
      await action();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "未能更新供应商设置。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function select(id: string | null) {
    void run(async () => {
      const rpc = await getDesktopRpc();
      onUpdate(await rpc.request.selectProvider({ id }, { maxRequestTime: 90000 }));
      await onSwitch();
    });
  }
  async function chooseDefault(id: string, model: string) {
    await run(async () => {
      const rpc = await getDesktopRpc();
      const next = await rpc.request.updateProviderDefault(
        { id, model },
        { maxRequestTime: 20000 },
      );
      onUpdate(next);
      if (next.activeId === id) await onSwitch();
      setEditing(null);
    });
  }
  const following = !settings.activeId;
  return (
    <div className="settings-providers">
      <div className="provider-heading">
        <h3 id={headingId}>模型供应商</h3>
        <div className="provider-heading-actions">
          {!adding && (
            <button
              type="button"
              className="settings-center-action"
              aria-expanded={showUsage}
              onClick={() => setShowUsage(!showUsage)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M2 13V8m5 5V3m5 10V6" />
              </svg>
              用量
            </button>
          )}
          <button
            type="button"
            className="settings-center-action"
            disabled={busy}
            aria-expanded={adding}
            onClick={() => {
              setShowUsage(false);
              setAdding(!adding);
              setEditing(null);
              setFound([]);
              setNotice("");
            }}
          >
            {!adding && (
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M8 2v12M2 8h12" />
              </svg>
            )}
            {adding ? "取消" : "新增供应商"}
          </button>
        </div>
      </div>
      {showUsage && (
        <ProviderUsage
          key={JSON.stringify([workspacePath, managed, settings.activeId])}
          workspacePath={workspacePath}
          localOnly={managed || !following}
        />
      )}
      {!adding && (
        <>
          <div className="provider-card" data-current={following}>
            <span className="provider-logo" aria-hidden="true">
              <svg viewBox="0 0 24 24">
                <path d={managed ? "M3 8h17l-4-4M21 16H4l4 4" : "M5 5l7 7-7 7M13 19h7"} />
              </svg>
            </span>
            <div className="provider-info">
              <strong>{managed ? "CC Switch" : "Codex"}</strong>
              <span>
                {managed
                  ? following
                    ? "供应商跟随 Codex，在 CC Switch 中切换"
                    : "当前项目需跟随 Codex"
                  : detected
                    ? "本机有 CC Switch 数据，当前项目未检测到标记"
                    : following
                      ? "供应商跟随 Codex"
                      : "使用本机 Codex 配置"}
              </span>
            </div>
            {following ? (
              <span className="provider-current">使用中</span>
            ) : (
              <button
                type="button"
                className="settings-center-action"
                disabled={busy}
                onClick={() => select(null)}
              >
                跟随 Codex
              </button>
            )}
          </div>
          {settings.profiles.map((p) => (
            <div
              key={p.id}
              className="provider-card"
              data-current={settings.activeId === p.id && !managed}
            >
              <span className="provider-logo" aria-hidden="true">
                {Array.from(p.name)[0]?.toUpperCase()}
              </span>
              <div className="provider-info">
                <strong title={p.name}>{p.name}</strong>
                <span title={p.baseUrl}>
                  {p.protocol === "chat-completions" ? "Chat Completions · " : ""}
                  {p.baseUrl}
                </span>
              </div>
              <div className="provider-tools">
                <SettingsSelect
                  aria-label={p.name + " 默认模型"}
                  value={editing === p.id && !found.includes(p.model) ? "" : p.model}
                  disabled={busy}
                  options={[
                    ...(editing === p.id && !found.includes(p.model)
                      ? [{ value: "", label: "请选择", disabled: true }]
                      : []),
                    ...(editing === p.id ? found : p.models).map((model) => ({
                      value: model,
                      label: model,
                    })),
                  ]}
                  onChange={(event) => void chooseDefault(p.id, event.currentTarget.value)}
                />
                <SettingsIconButton
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const rpc = await getDesktopRpc();
                      const list = await rpc.request.discoverProviderModels(
                        { id: p.id },
                        { maxRequestTime: 20000 },
                      );
                      setAdding(false);
                      setEditing(p.id);
                      setFound(list);
                      if (list.includes(p.model)) {
                        const next = await rpc.request.updateProviderDefault(
                          { id: p.id, model: p.model },
                          { maxRequestTime: 20000 },
                        );
                        onUpdate(next);
                        if (next.activeId === p.id) await onSwitch();
                      }
                    })
                  }
                  label={`刷新 ${p.name} 的模型列表`}
                  icon="refresh"
                />
                {!managed &&
                  (settings.activeId === p.id ? (
                    <span className="provider-current">使用中</span>
                  ) : (
                    <button
                      className="settings-center-action"
                      type="button"
                      disabled={busy}
                      title="只影响新连接"
                      onClick={() => select(p.id)}
                    >
                      启用
                    </button>
                  ))}
              </div>
            </div>
          ))}
        </>
      )}
      {adding && (
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            void run(async () => {
              const value = (key: string) => {
                const field = data.get(key);
                return typeof field === "string" ? field : "";
              };
              const rpc = await getDesktopRpc();
              const baseUrl = value("baseUrl");
              const apiKey = value("apiKey");
              if (!found.length) {
                const list = await rpc.request.discoverProviderModels(
                  { baseUrl, apiKey },
                  { maxRequestTime: 20000 },
                );
                setFound(list);
                return;
              }
              const updated = await rpc.request.saveProviderProfile(
                {
                  name: value("name"),
                  protocol:
                    value("protocol") === "chat-completions" ? "chat-completions" : "responses",
                  baseUrl,
                  model: value("model"),
                  apiKey,
                },
                { maxRequestTime: 20000 },
              );
              form.reset();
              onUpdate(updated);
              setAdding(false);
              setFound([]);
              if (managed)
                setNotice(
                  "已保存。请先在 CC Switch 中解除当前项目的供应商管理，再启用独立供应商。",
                );
            });
          }}
        >
          {(
            [
              ["name", "显示名称", "text", 80],
              ["baseUrl", "API 基础地址", "url", 512],
              ["apiKey", "API Key", "password", 2048],
            ] as const
          ).map(([name, label, type, maxLength]) => (
            <label key={name} className="settings-text-field">
              <strong>{label}</strong>
              <input
                placeholder={
                  name === "baseUrl"
                    ? "https://api.example.com/v1"
                    : name === "name"
                      ? "供应商名称"
                      : "输入 API Key"
                }
                readOnly={busy}
                onChange={() => {
                  if (name !== "name") setFound([]);
                }}
                className={
                  name === "baseUrl"
                    ? "settings-text-input settings-path-input"
                    : "settings-text-input"
                }
                name={name}
                type={type}
                maxLength={maxLength}
                required
                spellCheck={false}
                autoComplete={name === "apiKey" ? "new-password" : "off"}
              />
            </label>
          ))}
          <label className="settings-text-field">
            <strong>API 协议</strong>
            <SettingsSelect
              name="protocol"
              defaultValue="responses"
              disabled={busy}
              options={[
                { value: "responses", label: "OpenAI Responses" },
                { value: "chat-completions", label: "OpenAI Chat Completions" },
              ]}
            />
          </label>
          {found.length > 0 && (
            <label className="settings-text-field">
              <strong>默认模型</strong>
              <SettingsSelect
                name="model"
                required
                defaultValue={found[0]}
                options={found.map((model) => ({ value: model, label: model }))}
              />
            </label>
          )}
          <div className="provider-submit">
            <button
              type="submit"
              className="settings-center-action"
              disabled={busy}
              aria-busy={busy}
            >
              {found.length ? "保存供应商" : "获取模型列表"}
            </button>
          </div>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
