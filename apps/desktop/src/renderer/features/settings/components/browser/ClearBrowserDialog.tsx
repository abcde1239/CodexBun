import { Notification } from "@renderer/features/app/components/Notification";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

type ClearSelection = { history: boolean; siteData: boolean };

export function ClearBrowserDialog({
  onClose,
  onHistoryCleared,
  onComplete,
}: {
  onClose: () => void;
  onHistoryCleared: () => void;
  onComplete: (message: string) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [selection, setSelection] = useState<ClearSelection>({
    history: false,
    siteData: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);
  async function clear() {
    if (lock.current || !(selection.history || selection.siteData)) return;
    lock.current = true;
    setBusy(true);
    setError("");
    let historyCleared = false;
    try {
      const rpc = await getDesktopRpc();
      if (selection.history) {
        await rpc.request.clearOpenedSites();
        historyCleared = true;
        onHistoryCleared();
        setSelection((current) => ({ ...current, history: false }));
      }
      const pending = selection.siteData && (await rpc.request.clearBrowserSiteData()).pending;
      onComplete(pending ? "已重置内置浏览器。剩余文件将在重启后清理。" : "已清除所选浏览数据。");
    } catch {
      setError(
        historyCleared ? "浏览记录已清除。内置浏览器数据清理失败，请重试。" : "清理失败，请重试。",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      className="browser-clear-dialog"
      aria-labelledby={title}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        if (!lock.current) onClose();
      }}
    >
      <h3 id={title}>清除浏览数据</h3>
      {(
        [
          ["history", "浏览记录", "本次运行中记住的网站。"],
          ["siteData", "Cookie 和网站数据", "关闭内置网页窗口，清除 Cookie、缓存和网站存储。"],
        ] as const
      ).map(([key, label, description]) => (
        <label key={key} className="browser-clear-choice">
          <input
            type="checkbox"
            checked={selection[key]}
            disabled={busy}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setSelection((current) => ({ ...current, [key]: checked }));
            }}
          />
          <span>
            <strong>{label}</strong>
            <small>{description}</small>
          </span>
        </label>
      ))}
      {error && <Notification type="error">{error}</Notification>}
      <div className="settings-organization-actions">
        <button className="settings-center-action" type="button" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className="settings-center-action"
          type="button"
          disabled={busy || !(selection.history || selection.siteData)}
          onClick={() => void clear()}
        >
          {busy ? "正在清除…" : "删除数据"}
        </button>
      </div>
    </dialog>
  );
}
