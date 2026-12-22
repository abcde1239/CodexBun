import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useRef, useState } from "react";
import type { CliUpdateState } from "@shared/app/cliManagement";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsSwitchRow } from "../controls/SettingsSwitchRow";
import "../projects/project-environment.css";

// A competing installation can hold the host lease for ten minutes before download and extraction.
const updateTimeout = 22 * 60_000;
const pollWindow = 12 * 60_000;
const pollInterval = 2_000;

type Props = { onSuccess: () => void };

function message(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function updating(state: CliUpdateState) {
  return state.phase === "checking" || state.phase === "updating";
}

export function CliManagementSettings({ onSuccess }: Props) {
  const [state, setState] = useState<CliUpdateState>();
  const [mode, setMode] = useState<"read" | "watch" | "settled">("read");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const wasActive = useRef(false);

  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useEffect(() => {
    if (mode === "settled") return;
    let live = true;
    const current = generation.current;
    const deadline = Date.now() + pollWindow;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await (await getDesktopRpc()).request.getCliUpdateState();
        if (!live || current !== generation.current) return;
        setState(next);
        if (updating(next) || pending) {
          wasActive.current = true;
          if (Date.now() < deadline) {
            timer = setTimeout(() => void read(), pollInterval);
            return;
          }
          setError("状态刷新已暂停。可重新读取托管更新进度。");
        } else if (wasActive.current && next.phase === "idle") {
          wasActive.current = false;
          onSuccess();
        }
      } catch (cause) {
        if (!live || current !== generation.current) return;
        setError(message(cause, "无法读取托管更新状态。"));
      }
      setMode("settled");
    }
    if (mode === "watch") timer = setTimeout(() => void read(), pollInterval);
    else void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mode, pending, onSuccess]);

  async function change(action: "check" | "system" | boolean) {
    const current = ++generation.current;
    wasActive.current = true;
    setPending(true);
    setError("");
    setMode("watch");
    try {
      const { request } = await getDesktopRpc();
      const options = { maxRequestTime: updateTimeout };
      const next =
        typeof action === "boolean"
          ? await request.setCliAutoUpdate({ enabled: action }, options)
          : action === "system"
            ? await request.useSystemCli(undefined, { maxRequestTime: 15_000 })
            : await request.checkCliUpdate(undefined, options);
      if (current !== generation.current) return;
      setState(next);
      wasActive.current = updating(next);
      setMode(updating(next) ? "read" : "settled");
      if (next.phase === "idle") onSuccess();
      setError("");
    } catch (cause) {
      if (current !== generation.current) return;
      setError(message(cause, "无法确认操作结果，请重新读取托管更新状态。"));
      setMode("settled");
    } finally {
      if (current === generation.current) {
        generation.current++;
        setPending(false);
      }
    }
  }

  const disabled = pending || !state || updating(state) || !!error || mode !== "settled";
  const status =
    state?.phase === "checking"
      ? "正在检查托管版本…"
      : state?.phase === "updating"
        ? "正在更新托管版本…"
        : pending
          ? "正在处理…"
          : state?.checkedAt != null
            ? "上次检查：" + new Date(state.checkedAt).toLocaleString()
            : state
              ? "尚未检查更新。"
              : error
                ? ""
                : "";
  return (
    <>
      <SettingsSwitchRow
        title="自动更新托管 CLI"
        description="使用宿主指定路径或自选路径时，自动检查暂停，仍可手动更新托管副本。关闭自动更新后，已安装的托管版本仍可使用。"
        checked={state?.enabled ?? false}
        disabled={disabled}
        onChange={(enabled) => void change(enabled)}
      />
      <div className="settings-center-form-row">
        <span>
          <strong>托管版本</strong>
          <span>
            {state ? (
              (state.version ?? "未启用托管版本")
            ) : error ? (
              "版本未知"
            ) : (
              <LoadingSkeleton scene="label" label="正在读取托管更新状态" />
            )}{" "}
            · 宿主指定路径和自选路径优先。
          </span>
          <span role="status">{status}</span>
        </span>
        <div className="settings-organization-actions">
          <button
            type="button"
            className="settings-center-action"
            disabled={disabled}
            onClick={() => void change("check")}
          >
            检查并更新
          </button>
          {state?.version && (
            <button
              type="button"
              className="settings-center-action"
              disabled={disabled}
              title="停止自动更新并取消选用托管版本，保留宿主指定路径和自选路径。"
              onClick={() => void change("system")}
            >
              恢复使用系统 CLI
            </button>
          )}
        </div>
      </div>
      {(error || state?.phase === "error") && (
        <Notification type="error">
          {error || state?.error || "托管更新失败，请重试。"}
        </Notification>
      )}
      {error && (
        <button
          type="button"
          className="settings-center-action"
          disabled={mode === "read"}
          onClick={() => {
            setError("");
            setMode("read");
          }}
        >
          重新读取更新状态
        </button>
      )}
    </>
  );
}
