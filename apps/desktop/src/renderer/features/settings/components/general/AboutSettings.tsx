import { useEffect, useRef, useState } from "react";
import { version } from "../../../../../../package.json";
import { releases } from "../../../../../../../../packages/update-protocol/index";
import type { UpdateAction, UpdateState } from "@shared/app/appUpdates";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsSelectRow } from "../controls/SettingsSelectRow";
import { AgentDiagnosticsSettings } from "./AgentDiagnosticsSettings";
import "./about-settings.css";

const modes = [
  { label: "自动下载", value: "download" },
  { label: "仅提醒", value: "notify" },
  { label: "手动检查", value: "manual" },
] as const;
function status(state: UpdateState) {
  switch (state.phase) {
    case "disabled":
      return "此构建不支持应用更新";
    case "latest":
      return "已是最新版本";
    case "available":
      return `可更新至 ${state.version}`;
    case "installing":
      return `准备更新至 ${state.version}`;
    case "ready":
      return `版本 ${state.version} 已下载并验证`;
    case "downloading":
      return `正在下载 ${state.version} · ${state.progress}%`;
    case "error":
      return "更新未完成，请重试";
    case "checking":
      return "正在检查更新";
    case "idle":
      return "应用更新";
  }
}
export function AboutSettings() {
  const [state, setState] = useState<UpdateState | undefined>(
    isDesktop ? undefined : { phase: "disabled", mode: "manual" },
  );
  const [notesError, setNotesError] = useState(false);
  const [error, setError] = useState(false);
  const [pending, setPending] = useState<UpdateAction["action"]>();
  const ticket = useRef(0);
  async function send(command: UpdateAction) {
    const id = ++ticket.current;
    if (command.action !== "read") setPending(command.action);
    try {
      const result = await (await getDesktopRpc()).request.appUpdate(command);
      if (ticket.current === id) {
        setState(result);
        setError(false);
      }
    } catch {
      if (ticket.current === id) setError(true);
    } finally {
      if (ticket.current === id) setPending(undefined);
    }
  }
  useEffect(() => {
    if (!isDesktop) return;
    void send({ action: "read" });
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      refresh ??= setTimeout(() => {
        refresh = undefined;
        void send({ action: "read" });
      }, 200);
    };
    window.addEventListener("codexbun-app-update", changed);
    return () => {
      clearTimeout(refresh);
      window.removeEventListener("codexbun-app-update", changed);
      ticket.current++;
    };
  }, []);
  const downloading = state?.phase === "downloading";
  const checking = pending === "check" || (!error && state?.phase === "checking");
  const installing = pending === "install" || (!error && state?.phase === "installing");
  const busy = checking || installing;
  async function notes() {
    setNotesError(false);
    const url = `${releases}/latest`;
    if (!isDesktop) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    try {
      await (await getDesktopRpc()).request.openExternalHttpsLink({ url, destination: "system" });
    } catch {
      setNotesError(true);
    }
  }
  const available = state?.phase === "available",
    ready = state?.phase === "ready";
  return (
    <section className="settings-center-section about-settings">
      <header>
        <img alt="" width="56" height="56" src="./app.ico" />
        <div>
          <strong>CodexBun</strong>
          <span>版本 {version} · Windows x64</span>
        </div>
      </header>
      <div className="settings-center-form-row">
        <span aria-live="polite">
          {!state && !error ? (
            <LoadingSkeleton scene="label" label="正在检查更新" />
          ) : (
            <strong>
              {checking ? "正在检查更新" : error ? "暂时无法获取更新状态" : state && status(state)}
            </strong>
          )}
          {state?.phase === "downloading" ? (
            <progress aria-label="下载进度" max={100} value={state.progress} />
          ) : state?.checkedAt ? (
            <span>
              上次检查：
              {new Date(state.checkedAt).toLocaleString(undefined, {
                dateStyle: "short",
                timeStyle: "short",
              })}
            </span>
          ) : null}
        </span>
        {state?.phase !== "disabled" && (
          <button
            className="settings-center-action"
            type="button"
            aria-busy={busy}
            disabled={!!pending || busy || (!error && !state)}
            onClick={() =>
              void send({
                action: error
                  ? "read"
                  : downloading
                    ? "cancel"
                    : ready
                      ? "install"
                      : available
                        ? "download"
                        : "check",
              })
            }
          >
            {busy && <span className="about-update-spinner" aria-hidden="true" />}
            {checking
              ? "检查中…"
              : installing
                ? "准备安装…"
                : error
                  ? "重试"
                  : downloading
                    ? "取消下载"
                    : ready
                      ? "重启并更新"
                      : available
                        ? "下载更新"
                        : "检查更新"}
          </button>
        )}
      </div>
      {state && state.phase !== "disabled" && (
        <SettingsSelectRow
          title="更新方式"
          options={modes}
          value={state.mode}
          disabled={!!pending || busy || downloading}
          onChange={(value) => {
            const mode = modes.find((entry) => entry.value === value);
            if (mode) void send({ action: "mode", mode: mode.value });
          }}
        />
      )}
      {ready && !error && (
        <button
          type="button"
          className="about-release-link"
          disabled={!!pending}
          onClick={() => void send({ action: "reveal" })}
        >
          显示安装包
        </button>
      )}
      <button type="button" className="about-release-link" onClick={() => void notes()}>
        查看发行说明
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 18 18 6M7 6h11v11" />
        </svg>
      </button>
      {notesError && (
        <span role="status" className="settings-center-error">
          无法打开发行说明。
        </span>
      )}
      {isDesktop && <AgentDiagnosticsSettings />}
    </section>
  );
}
