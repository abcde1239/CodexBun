import { locale } from "@codexbun/presentation/locale";
import { useId, useRef, useState } from "react";
import { AgentAvatar } from "./AgentAvatar";
import type { ReactNode } from "react";

const lineCount = new Intl.NumberFormat(locale);

export function ChildThreadRows({
  ids,
  names,
  trailing,
  details,
  onOpen,
  blocked,
  restoreFocus,
  onRestoreFocus,
}: {
  ids: readonly string[];
  names?: ReadonlyMap<string, string>;
  trailing?: (id: string) => string;
  details?: (id: string) => ReactNode;
  onOpen?: (id: string, name?: string) => Promise<boolean>;
  blocked?: boolean;
  restoreFocus?: string;
  onRestoreFocus?: (row: HTMLElement, child: string) => void;
}) {
  const [pending, setPending] = useState<string>();
  const [unavailable, setUnavailable] = useState<string>();
  const focused = useRef<string>(undefined);
  const opening = useRef(false);
  const announce = useId();
  async function open(id: string) {
    if (!onOpen || blocked || opening.current) return;
    opening.current = true;
    setPending(id);
    setUnavailable(undefined);
    try {
      if (!(await onOpen(id, names?.get(id)))) setUnavailable(id);
    } catch {
      setUnavailable(id);
    } finally {
      opening.current = false;
      setPending(undefined);
    }
  }
  return (
    <>
      <ul className="thread-summary-children">
        {ids.map((id, index) => {
          const label = names?.get(id) || `子会话 ${lineCount.format(index + 1)}`;
          const icon = <AgentAvatar id={id} />;
          return (
            <li key={id}>
              {onOpen ? (
                <button
                  type="button"
                  className="thread-summary-repo thread-summary-child"
                  title={names?.get(id) || id}
                  aria-disabled={blocked || pending !== undefined}
                  aria-describedby={pending === id || unavailable === id ? announce : undefined}
                  ref={(button) => {
                    if (!button || id !== restoreFocus || focused.current === id) return;
                    focused.current = id;
                    button.focus({ preventScroll: true });
                    onRestoreFocus?.(button, id);
                  }}
                  onClick={() => void open(id)}
                >
                  <span className="thread-summary-child-label">
                    {icon}
                    <bdi>{label}</bdi>
                  </span>
                  <bdi className="thread-summary-child-meta">
                    {trailing ? trailing(id) : id.slice(-8)}
                  </bdi>
                </button>
              ) : (
                <span className="thread-summary-child-label" title={id}>
                  {icon}
                  <span>
                    {label} · <bdi>{id.slice(-8)}</bdi>
                  </span>
                </span>
              )}
              {details?.(id)}
            </li>
          );
        })}
      </ul>
      <p id={announce} role="status" className="thread-summary-count">
        {pending
          ? "正在打开子会话…"
          : unavailable
            ? "子会话暂不可用。"
            : !onOpen
              ? "此工作区不支持打开子会话。"
              : null}
      </p>
    </>
  );
}
