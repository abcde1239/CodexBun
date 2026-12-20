import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import type { UpdateState } from "@shared/app/appUpdates";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { readCliUpdate, subscribeCliUpdate } from "@renderer/services/platform/cliUpdateNotice";
import "./update-button.css";

function useAppUpdate() {
  const [state, setState] = useState<UpdateState>();
  useEffect(() => {
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      const id = ++generation;
      try {
        const result = await (await getDesktopRpc()).request.appUpdate({ action: "read" });
        if (generation === id) setState(result);
      } catch {
        /* Keep the last known state on a transient bridge failure. */
      }
    }
    const changed = () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void read();
      }, 200);
    };
    window.addEventListener("codexbun-app-update", changed);
    void read();
    return () => {
      generation++;
      clearTimeout(timer);
      window.removeEventListener("codexbun-app-update", changed);
    };
  }, []);
  return state;
}
function appLabel(state?: UpdateState) {
  switch (state?.phase) {
    case "available":
      return `可下载 ${state.version}`;
    case "downloading":
      return `正在下载 ${state.progress ?? 0}%`;
    case "ready":
      return `${state.version} 已就绪，重启并更新`;
    case "installing":
      return "正在准备安装";
  }
}
export function UpdateButton({ onOpen }: { onOpen: (page: "about" | "configuration") => void }) {
  const state = useAppUpdate();
  const app = appLabel(state);
  const cli = useSyncExternalStore(subscribeCliUpdate, readCliUpdate);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  if (!app && !cli) return null;
  const engine = cli && `正在更新至 ${cli.version}`;
  const busy =
    state?.phase === "downloading" || state?.phase === "installing" || cli?.phase === "updating";
  const label = [app && `CodexBun · ${app}`, engine && `Codex 托管引擎 · ${engine}`]
    .filter(Boolean)
    .join("；");
  function open(page: "about" | "configuration") {
    panel.current?.hidePopover?.();
    onOpen(page);
  }
  return (
    <>
      <button
        type="button"
        className="workbench-update"
        aria-label={label}
        title={label}
        popoverTarget={id}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const style = panel.current!.style;
          style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 260))}px`;
          if (rect.top > 160) {
            style.bottom = `${window.innerHeight - rect.top + 8}px`;
            style.top = "auto";
          } else {
            style.top = `${rect.bottom + 8}px`;
            style.bottom = "auto";
          }
        }}
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {busy ? (
            <path className="update-spin" d="M21 12a9 9 0 1 1-9-9" />
          ) : state?.phase === "ready" ? (
            <path d="M4 10a8.4 8.4 0 1 1 1 7M4 4v6h6" />
          ) : (
            <path d="M12 3v12m-5-5 5 5 5-5M3 14v3.5A3.5 3.5 0 0 0 6.5 21h11a3.5 3.5 0 0 0 3.5-3.5V14" />
          )}
        </svg>
      </button>
      <div
        ref={panel}
        id={id}
        popover="auto"
        className="workbench-updates"
        role="group"
        aria-label="软件更新"
      >
        {app && (
          <button type="button" onClick={() => open("about")}>
            CodexBun<span>{app}</span>
          </button>
        )}
        {engine && (
          <button type="button" onClick={() => open("configuration")}>
            Codex 引擎<span>托管 CLI · {engine}</span>
          </button>
        )}
      </div>
    </>
  );
}
