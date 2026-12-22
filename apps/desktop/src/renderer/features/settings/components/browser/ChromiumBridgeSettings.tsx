import { Notification } from "@renderer/features/app/components/Notification";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { ChromiumBridgeCommand, ChromiumBridgeStatus } from "@shared/computer/chromiumBridge";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { ChromeSettingsIcon } from "./ChromeSettingsIcon";

const registrationLabel = {
  unsupported: "此平台暂不支持 Chrome 桥接。",
  unbundled: "此桌面运行环境未随附 Chrome 扩展和桥接。",
  missing: "本机桥接尚未启用。",
  registered: "本机桥接已启用。",
  repair: "本机桥接需要修复。",
  disabled: "本机桥接已关闭。",
  conflict: "由其他安装配置。请从原安装中关闭桥接，再回到这里刷新。",
};
const sharingLabel = {
  active: "已有 Chrome 标签页正在共享。",
  paused: "Chrome 标签页共享已暂停。",
  inactive: "当前没有共享的 Chrome 标签页。",
  unknown: "暂时无法确认共享状态。",
};
const stopInChrome =
  "请先刷新状态。也可在 Chrome 扩展浮窗中选择「停止共享」或「停止全部共享」，或者关闭所有已共享的标签页。";

type BridgeAction = ChromiumBridgeCommand["action"];

export function ChromiumBridgeSettings({ returnToComputer }: { returnToComputer?: () => void }) {
  const instructions = useId();
  const [status, setStatus] = useState<ChromiumBridgeStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"operation" | "stop-unconfirmed">();
  const lock = useRef<AbortController>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const manage = useCallback(
    async (
      action: BridgeAction,
      {
        source,
        passive = false,
      }: {
        source?: HTMLButtonElement;
        passive?: boolean;
      } = {},
    ) => {
      if (lock.current) return;
      const owner = new AbortController();
      lock.current = owner;
      setBusy(true);
      if (!passive) setError(undefined);
      const restoreFocus = () => {
        if (source && document.activeElement === source && action !== "openExtensionDirectory") {
          refresh.current?.focus({ preventScroll: true });
        }
      };
      try {
        const rpc = await getDesktopRpc();
        if (owner.signal.aborted) return;
        const result = await rpc.request.manageChromiumBridge(
          { action },
          { maxRequestTime: 30000 },
        );
        if (owner.signal.aborted) return;
        restoreFocus();
        setStatus(result);
        if ((action === "disable" || action === "revoke") && result.share !== "inactive") {
          setError("stop-unconfirmed");
        } else if (action === "status" && result.share === "inactive") {
          setError((previous) => (previous === "stop-unconfirmed" ? undefined : previous));
        }
      } catch {
        if (owner.signal.aborted) return;
        const failedStop = action === "revoke" || action === "disable";
        if (failedStop) restoreFocus();
        if (action === "status" || failedStop) {
          setStatus((previous) => previous && { ...previous, share: "unknown" });
        }
        if (!passive) setError(failedStop ? "stop-unconfirmed" : "operation");
      } finally {
        if (lock.current === owner) {
          lock.current = null;
          setBusy(false);
        }
      }
    },
    [],
  );
  useEffect(() => {
    void manage("status");
    return () => {
      lock.current?.abort();
      lock.current = null;
    };
  }, [manage]);

  const registration = status?.registration;
  useEffect(() => {
    if (registration === "unsupported" || registration === "unbundled") return;
    const onWindowFocus = () => void manage("status", { passive: true });
    window.addEventListener("focus", onWindowFocus);
    return () => window.removeEventListener("focus", onWindowFocus);
  }, [manage, registration]);

  if (registration === "unsupported") return null;
  const loaded = !!registration && registration !== "unbundled";
  const registered = registration === "registered";
  const canEnable = registration === "missing" || registration === "disabled";
  const canDisable = registered || registration === "repair";
  const share = status?.share;
  const canStop = share === "active" || share === "paused";
  const primary = canStop
    ? button("revoke", "停止全部共享")
    : share === "unknown"
      ? button("status", "刷新状态")
      : canEnable
        ? button("enable", "允许并配置本机桥接")
        : registration === "repair"
          ? button("enable", "修复桥接")
          : registered
            ? button("openExtensionDirectory", "打开扩展目录")
            : null;
  function button(action: BridgeAction, label: string) {
    return (
      <button
        type="button"
        className="settings-center-action"
        aria-disabled={busy}
        aria-describedby={action === "enable" ? instructions : undefined}
        onClick={(event) => void manage(action, { source: event.currentTarget })}
      >
        {action === "revoke" ? <strong>{label}</strong> : label}
      </button>
    );
  }
  return (
    <section className="settings-center-section chromium-bridge" aria-label="CodexBun Chrome 扩展">
      <div className="settings-heading-actions">
        <h3 tabIndex={-1} data-settings-chrome-bridge>
          Chrome 扩展
        </h3>
        <div className="chromium-bridge-heading-buttons">
          {returnToComputer && (
            <button
              type="button"
              className="settings-center-action chromium-bridge-back"
              onClick={returnToComputer}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                aria-hidden="true"
              >
                <path d="m14 6-6 6 6 6" />
              </svg>
              返回电脑操控
            </button>
          )}
          {registration !== "unbundled" && (
            <SettingsIconButton
              ref={refresh}
              icon="refresh"
              label="刷新 Chrome 扩展桥接状态"
              aria-disabled={busy}
              onClick={() => void manage("status")}
            />
          )}
        </div>
      </div>
      <div className="settings-center-form-row chromium-bridge-row">
        <span>
          <ChromeSettingsIcon />
          <strong>共享指定标签页</strong>
          <span role="status" className="chromium-bridge-status">
            <span
              className="chromium-bridge-dot"
              data-tone={
                share === "active"
                  ? "active"
                  : share === "paused" ||
                      share === "unknown" ||
                      registration === "repair" ||
                      registration === "conflict"
                    ? "attention"
                    : "neutral"
              }
              aria-hidden="true"
            />
            <span>
              {registration
                ? registrationLabel[registration]
                : busy
                  ? "正在检查本机桥接…"
                  : "尚未确认本机桥接状态。"}
              {loaded && share && <> {sharingLabel[share]}</>}
            </span>
          </span>
          {(canEnable || registration === "repair") && (
            <span id={instructions}>
              为当前 Windows 用户注册本机桥接，之后在 Chrome 中加载扩展。
            </span>
          )}
          {registered && share === "inactive" && (
            <span>打开 Chrome 扩展浮窗，选择「共享标签页」。</span>
          )}
          {share === "paused" && <span>如需继续，在 Chrome 扩展浮窗选择「恢复」。</span>}
          {share === "unknown" && error !== "stop-unconfirmed" && <span>{stopInChrome}</span>}
        </span>
        {primary && <div className="chromium-bridge-actions">{primary}</div>}
      </div>
      {registered && (
        <details className="chromium-bridge-details computer-grant-details">
          <summary>如何在 Chrome 中加载扩展</summary>
          <ol>
            <li>
              打开扩展目录。切到想使用的 Chrome 个人资料，访问 <code>chrome://extensions</code>。
            </li>
            <li>开启开发者模式，选择「加载已解压的扩展程序」，选中该目录。</li>
            <li>
              在扩展浮窗选择「共享标签页」。切换标签页不会自动共享；用「也共享此标签页」添加其他页。已共享的标签页跳到不同来源或关闭时，只移除该页。
            </li>
          </ol>
          {share !== "inactive" && button("openExtensionDirectory", "打开扩展目录")}
        </details>
      )}
      {canDisable && (
        <details className="chromium-bridge-details computer-grant-details">
          <summary>停用本机桥接</summary>
          <p>关闭桥接也会尝试停止所有共享。</p>
          {button("disable", "关闭桥接")}
        </details>
      )}
      {error && (
        <Notification type="error">
          {error === "stop-unconfirmed"
            ? "未能确认共享已停止。" + stopInChrome
            : "Chrome 扩展管理操作失败，请刷新后重试。"}
        </Notification>
      )}
    </section>
  );
}
