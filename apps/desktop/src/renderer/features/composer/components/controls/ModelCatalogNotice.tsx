import { readCcsFootprint } from "@renderer/services/settingsReads";
import { ChatGptLogin } from "./ChatGptLogin";
import "./model-catalog-notice.css";
import { useId, useLayoutEffect, useRef, useEffect, useState } from "react";
import type { StartupModelIssue } from "@shared/composer/composerModel";

const issues = {
  "cli-missing": [
    "未安装 Codex CLI",
    "打开配置查看安装命令。安装后重试，使用系统 PATH 安装时可能需要重启 CodexBun。",
  ],
  "cli-unavailable": [
    "无法运行 Codex CLI",
    "在配置中检查或重新选择 Codex CLI 路径。如果通过 npm 安装，请确认 Node.js 可用。",
  ],
  login: ["Codex 尚未登录", "选择连接方式，或重新检测已有配置。"],
  handshake: [
    "无法连接 Codex 引擎",
    "Codex CLI 可以运行，但 App Server 未完成初始化。请在配置中检查 CLI 版本和启动路径。",
  ],
  provider: [
    "模型供应商不可用",
    "请在模型配置中检查供应商地址、凭据和默认模型。使用 CC Switch 时请先在其中检查配置。",
  ],
} satisfies Record<StartupModelIssue, [string, string]>;

export function ModelCatalogNotice({
  workspacePath,
  managed,
  conflict,
  status,
  issue,
  onRetry,
  onDismiss,
  onConfigure,
}: {
  workspacePath?: string;
  managed?: boolean;
  conflict?: boolean;
  status: "empty" | "error";
  issue?: StartupModelIssue;
  onRetry: () => void;
  onDismiss: () => void;
  onConfigure: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId(),
    description = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      dialog.querySelector("h1")?.focus();
    }
  }, []);
  const [found, setFound] = useState(false);
  const [busy, setBusy] = useState(false);
  const login = issue === "login" && !managed;
  useEffect(() => {
    if (!login) return;
    let current = true;
    void readCcsFootprint()
      .then((result) => {
        if (current) setFound(result === "found");
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [login]);
  function configure() {
    ref.current?.close();
    onConfigure();
  }
  const copy = managed
    ? [
        conflict ? "切换到 CC Switch" : "检查 CC Switch 配置",
        conflict
          ? "当前项目由 CC Switch 管理。请在模型配置中选择「跟随 Codex」。"
          : "在 CC Switch 中切换 Codex 供应商后，请重新检测。",
      ]
    : issue
      ? issues[issue]
      : undefined;
  return (
    <dialog
      ref={ref}
      className="project-editor model-connection"
      aria-labelledby={title}
      aria-describedby={description}
      onClose={onDismiss}
    >
      <h1 tabIndex={-1} id={title}>
        {login && found
          ? "连接 Codex"
          : (copy?.[0] ?? (status === "error" ? "未能读取模型列表" : "模型列表为空"))}
      </h1>
      <p id={description}>
        {copy?.[1] ??
          (status === "error"
            ? "请检查 Codex CLI 和供应商配置，或重试加载模型。"
            : "Codex 没有返回可选择的模型。请检查配置后重试。")}
      </p>
      {login && (
        <div className="connection-options">
          {found && (
            <button type="button" disabled={busy} onClick={onRetry}>
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <path d="M3 8h17l-4-4M21 16H4l4 4" />
              </svg>
              <span>
                重新检测 CC Switch
                <small>已检测到本机数据，请先在 CC Switch 中选择供应商</small>
              </span>
            </button>
          )}
          <ChatGptLogin workspacePath={workspacePath} onSuccess={onRetry} onBusy={setBusy} />
          <button type="button" disabled={busy} onClick={configure}>
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M14 14a6 6 0 1 0-4-4L3 17v4h4v-3h3z" />
              <circle cx="16" cy="8" r="1" />
            </svg>
            <span>
              配置 API Key<small>在模型配置中新增独立供应商</small>
            </span>
          </button>
        </div>
      )}
      <div className="project-editor-footer">
        <button type="button" onClick={() => ref.current?.close()}>
          暂不设置
        </button>
        {(!found || !login) && (
          <button
            type="button"
            disabled={busy}
            onClick={onRetry}
            className={managed && !conflict ? "project-editor-save" : undefined}
          >
            {managed ? "重新检测" : "重试"}
          </button>
        )}
        {!login && (
          <button
            type="button"
            className={managed && !conflict ? undefined : "project-editor-save"}
            onClick={configure}
          >
            {issue?.startsWith("cli-") || issue === "handshake" ? "前往配置" : "前往模型配置"}
          </button>
        )}
      </div>
    </dialog>
  );
}
