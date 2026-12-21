import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { selectMessages } from "@codexbun/presentation/locale";
import "./notification.css";

const labels = selectMessages({
  "zh-CN": { close: "关闭通知" },
  "en-US": { close: "Dismiss notification" },
  "ja-JP": { close: "通知を閉じる" },
});
const marks = {
  info: "M12 11v5m0-9v.3",
  success: "m7.5 12 3 3 6-6",
  warning: "M12 7v6m0 3v.3",
  error: "m9 9 6 6m0-6-6 6",
};
type Props = {
  title?: string;
  children: ReactNode;
  type?: keyof typeof marks;
  duration?: number;
  onClose?: () => void;
};

// A shared portal keeps notices from separate chat panes in one stack, outside their forms.
export function Notification(props: Props) {
  return (
    <Card key={typeof props.children === "string" ? props.children : props.title} {...props} />
  );
}
function Card({ title, children, type = "info", duration = 4500, onClose }: Props) {
  const anchor = useRef<HTMLTemplateElement>(null);
  const [target, setTarget] = useState<HTMLElement>();
  const [closed, setClosed] = useState(false);
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const remaining = useRef(duration);
  const callback = useRef(onClose);
  useLayoutEffect(() => {
    callback.current = onClose;
  }, [onClose]);
  useLayoutEffect(() => {
    if (closed) return;
    // A native modal makes body-level portals inert. Keep its notices in the same top layer.
    const owner = anchor.current?.closest("dialog") ?? document.body;
    let stack = owner.querySelector<HTMLElement>(":scope > .app-notifications");
    if (!stack) {
      stack = document.createElement("div");
      stack.className = "app-notifications";
      owner.append(stack);
    }
    const slot = document.createElement("div");
    stack.append(slot);
    setTarget(slot);
    return () => {
      slot.remove();
      if (!stack.childElementCount) stack.remove();
    };
  }, [closed]);
  function close() {
    setClosed(true);
    callback.current?.();
  }
  useEffect(() => {
    if (!target || closed || hover || focus || duration <= 0) return;
    const start = performance.now();
    const timer = window.setTimeout(close, remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [target, closed, hover, focus, duration]);
  if (closed) return null;
  return (
    <>
      <template ref={anchor} />
      {target &&
        createPortal(
          <div
            className="app-notification"
            onClick={(event) => event.stopPropagation()}
            data-type={type}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            onFocus={() => setFocus(true)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                close();
              }
            }}
          >
            <svg
              width="19"
              height="19"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="9.5" />
              <path d={marks[type]} />
            </svg>
            <div role={type === "error" ? "alert" : "status"}>
              {title && <strong>{title}</strong>}
              {children}
            </div>
            <button type="button" aria-label={labels.close} onClick={close}>
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="m4 4 8 8m0-8-8 8" />
              </svg>
            </button>
          </div>,
          target,
        )}
    </>
  );
}
