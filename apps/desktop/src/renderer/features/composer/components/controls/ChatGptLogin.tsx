import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

export function ChatGptLogin({
  workspacePath,
  onSuccess,
  onBusy,
  compact = false,
}: {
  workspacePath?: string;
  onSuccess: () => void;
  onBusy?: (busy: boolean) => void;
  compact?: boolean;
}) {
  const active = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function cancel() {
    const attempt = active.current;
    if (!attempt) return;
    active.current = undefined;
    void getDesktopRpc()
      .then((rpc) => rpc.request.cancelChatGptLogin({ attempt }))
      .catch(() => undefined);
  }
  useEffect(() => () => cancel(), []);
  async function start() {
    if (active.current) return;
    const attempt = crypto.randomUUID();
    active.current = attempt;
    setError("");
    setBusy(true);
    onBusy?.(true);
    try {
      const rpc = await getDesktopRpc();
      if (active.current !== attempt) return;
      const result = await rpc.request.loginWithChatGpt(
        { workspacePath, attempt },
        { maxRequestTime: 195000 },
      );
      if (active.current !== attempt) return;
      if (result === "success" || result === "changed") onSuccess();
      else
        setError(
          result === "busy"
            ? "另一个窗口正在登录。"
            : "登录未完成，请重试或在终端运行 codex login。",
        );
    } catch {
      if (active.current === attempt) setError("无法连接 Codex，请重试。");
    } finally {
      if (active.current === attempt) {
        active.current = undefined;
        setBusy(false);
        onBusy?.(false);
      }
    }
  }
  return (
    <>
      <button
        className={compact ? "settings-center-action" : undefined}
        type="button"
        onClick={() => {
          if (!busy) void start();
          else {
            cancel();
            setBusy(false);
            onBusy?.(false);
          }
        }}
      >
        {!compact && (
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21a8 7 0 0 1 16 0" />
          </svg>
        )}
        <span>
          {busy ? "取消登录" : "使用 ChatGPT 登录"}
          {!compact && (
            <small>
              {busy
                ? "请在浏览器中完成授权，随后将自动刷新模型"
                : "在浏览器中授权，与本机 Codex 共享登录状态"}
            </small>
          )}
        </span>
      </button>
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
    </>
  );
}
