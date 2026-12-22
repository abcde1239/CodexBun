import { Notification } from "@renderer/features/app/components/Notification";
import { messages } from "../locale";
import { useEffect, useRef, useState } from "react";
import { sendBrowserTab } from "@renderer/services/projectTools/browserTab";
import { useBrowserSurfaceLayout } from "../hooks/useBrowserSurfaceLayout";
import { createRequestId } from "@renderer/services/conversations/requestId";
import {
  useFullUrl,
  useRememberSites,
} from "@renderer/features/settings/preferences/browserPreferences";
import {
  parseBrowserAddress,
  browserAddressInput,
  type BrowserTabState,
  type BrowserTabCommand,
} from "@shared/computer/browserTab";
import { ToolIcon } from "./ToolIcon";
import "./browser-panel.css";

export function BrowserPanel({
  url,
  remember,
  visible,
  onState,
}: {
  url: string;
  remember: boolean;
  visible: boolean;
  onState: (state: { url?: string; session?: string | null }) => void;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const [session, setSession] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ url, back: false, forward: false });
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [closed, setClosed] = useState(false);
  const lastUrl = useRef(url);
  const report = useRef(onState);
  report.current = onState;
  const full = useFullUrl().value === "on";
  const rememberNavigation = useRememberSites().value === "on";
  useEffect(() => {
    const key = createRequestId();
    let disposed = false;
    let retired = false;
    setClosed(false);
    setError("");
    function update(event: Event) {
      const next = (event as CustomEvent<BrowserTabState>).detail;
      if (next.key !== key || disposed) return;
      if (next.closed) {
        retired = true;
        setClosed(true);
        setSession("");
        report.current({ session: null });
      } else if (!retired) {
        lastUrl.current = next.url;
        setState(next);
        report.current({ url: next.url });
      }
    }
    window.addEventListener("codexbun-browser-state", update);
    const address = attempt === 0 ? url : lastUrl.current;
    setState({ url: address, back: false, forward: false });
    void sendBrowserTab({ key, action: "open", url: address, remember })
      .then(() => {
        if (disposed) void sendBrowserTab({ key, action: "close" }).catch(() => {});
        else if (!retired) {
          setSession(key);
          report.current({ session: key });
        }
      })
      .catch(() => {
        if (!disposed) {
          setError(messages.browserOpenFailed);
          setClosed(true);
        }
      });
    return () => {
      disposed = true;
      window.removeEventListener("codexbun-browser-state", update);
      void sendBrowserTab({ key, action: "close" }).catch(() => {});
    };
  }, [url, remember, attempt]);

  const layoutFailed = useBrowserSurfaceLayout(surface, session, visible);
  async function action(command: BrowserTabCommand) {
    setError("");
    try {
      await sendBrowserTab(command);
    } catch {
      setError(messages.browseFailed);
    }
  }
  return (
    <>
      <form
        className="browser-toolbar"
        onMouseUp={(event) => {
          if (event.defaultPrevented || (event.button !== 3 && event.button !== 4)) return;
          event.preventDefault();
          if (
            !visible ||
            !session ||
            event.shiftKey ||
            event.ctrlKey ||
            event.altKey ||
            event.metaKey
          )
            return;
          const direction = event.button === 3 ? "back" : "forward";
          if (state[direction]) void action({ key: session, action: direction });
        }}
        aria-label={messages.browserNavigation}
        onSubmit={(event) => {
          event.preventDefault();
          const link = browserAddressInput((draft ?? state.url).trim());
          if (!link) {
            setError(messages.httpsOrLocal);
            return;
          }
          if (!session) return;
          void action({
            key: session,
            action: "navigate",
            url: link.url,
            remember: rememberNavigation,
          });
          (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        {(["back", "forward", "reload"] as const).map((name, i) => {
          const label = [messages.back, messages.forward, messages.refresh][i];
          return (
            <button
              type="button"
              key={name}
              aria-label={label}
              title={label}
              disabled={!session || (name !== "reload" && !state[name])}
              onClick={() => void action({ key: session, action: name })}
            >
              <ToolIcon name={name} />
            </button>
          );
        })}
        <input
          aria-label={messages.url}
          dir="ltr"
          spellCheck={false}
          autoComplete="off"
          value={draft ?? (full ? state.url : (parseBrowserAddress(state.url)?.host ?? ""))}
          onFocus={(event) => {
            setDraft(state.url);
            const input = event.currentTarget;
            requestAnimationFrame(() => {
              if (document.activeElement === input) input.select();
            });
          }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => setDraft(null)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </form>
      {(error || layoutFailed) && (
        <Notification type="error">{error || messages.pageUnavailable}</Notification>
      )}
      {closed && (
        <button
          type="button"
          className="browser-reopen"
          onClick={() => setAttempt((value) => value + 1)}
        >
          {messages.reopenPage}
        </button>
      )}
      <div className="browser-surface" ref={surface} />
    </>
  );
}
