import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { selectMessages } from "@codexbun/presentation/locale";
import { registerNotice, type NoticeTarget } from "../utils/notificationStack";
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

// Repeated actions restart the timer without accumulating notices for the same source.
export function useNotification() {
  const sequence = useRef(0);
  const [event, setEvent] = useState<{
    id: number;
    message: ReactNode;
    type: Props["type"];
    duration?: number;
  }>();
  const notify = useCallback(
    (message?: ReactNode, type: Props["type"] = "error", duration?: number) => {
      setEvent(
        message == null || message === ""
          ? undefined
          : {
              id: ++sequence.current,
              message,
              type,
              duration: duration ?? (type === "success" ? 2500 : undefined),
            },
      );
    },
    [],
  );
  const notice = event && (
    <Notification
      key={event.id}
      type={event.type}
      duration={event.duration}
      onClose={() => setEvent((current) => (current === event ? undefined : current))}
    >
      {event.message}
    </Notification>
  );
  return [notice, notify] as const;
}

// A shared portal keeps notices from separate chat panes in one stack, outside their forms.
export function Notification(props: Props) {
  const text = typeof props.children === "string" ? props.children : undefined;
  const key = JSON.stringify([props.type ?? "info", props.title, text, props.duration ?? 4500]);
  return <Card key={key} groupKey={text === undefined ? undefined : key} {...props} />;
}
function Card({
  groupKey,
  title,
  children,
  type = "info",
  duration = 4500,
  onClose,
}: Props & { groupKey?: string }) {
  const anchor = useRef<HTMLTemplateElement>(null);
  const [target, setTarget] = useState<NoticeTarget>();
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
    // Strict Mode can replay registration after a temporary promotion during cleanup.
    setTarget(undefined);
    return registerNotice(owner, groupKey, {
      show: setTarget,
      dismiss() {
        setClosed(true);
        callback.current?.();
      },
    });
  }, [closed, groupKey]);
  useEffect(() => {
    if (!target || closed || hover || focus || duration <= 0) return;
    const start = performance.now();
    const timer = window.setTimeout(target.close, remaining.current);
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
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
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
                event.preventDefault();
                event.stopPropagation();
                target.close();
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
            <button type="button" aria-label={labels.close} onClick={target.close}>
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
          target.slot,
        )}
    </>
  );
}
