import { Notification } from "@renderer/features/app/components/Notification";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import type { ChatState } from "../../state/chatState";
import "./turn-navigation.css";

type Turn = ChatState["turns"][number];
type Pane = RefObject<HTMLDivElement | null>;

function excerpt(turn: Turn) {
  const reply =
    turn.items.findLast((item) => item.kind === "reply" && item.phase !== "commentary") ??
    turn.items.findLast((item) => item.kind === "reply");
  const text = reply?.kind === "reply" ? reply.text : turn.error;
  return text
    ?.slice(0, 500)
    .replace(/^[#>*\s-]+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .trim();
}

function Bookmark({ turn }: { turn: Turn }) {
  const key = "codexBun.turnBookmark." + JSON.stringify([turn.threadId, turn.turnId]);
  const read = () => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  };
  const [saved, setSaved] = useState(read);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === key) setSaved(read());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [key]);
  return (
    <button
      type="button"
      className="turn-nav-bookmark"
      aria-label="回合书签"
      aria-pressed={saved}
      title={saved ? "移除书签" : "添加书签"}
      onClick={() => {
        try {
          if (saved) localStorage.removeItem(key);
          else localStorage.setItem(key, "1");
          setSaved(!saved);
          setFailed(false);
        } catch {
          setFailed(true);
        }
      }}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" fill={saved ? "currentColor" : "none"}>
        <path
          d="M3.5 13V4a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v9a.7.7 0 0 1-1 .62L8 11.8l-3.5 1.82a.7.7 0 0 1-1-.62Z"
          stroke="currentColor"
          strokeWidth="1.25"
        />
      </svg>
      {failed && (
        <Notification type="error" onClose={() => setFailed(false)}>
          书签未保存
        </Notification>
      )}
    </button>
  );
}

export const TurnNavigation = memo(function TurnNavigation({
  turns,
  start = 0,
  onEarlier,
  viewport,
  content,
}: {
  turns: Turn[];
  start?: number;
  onEarlier?: (index: number) => void;
  viewport: Pane;
  content: Pane;
}) {
  const list = useRef<HTMLDivElement>(null);
  const articles = useRef<HTMLElement[]>([]);
  const [current, setCurrent] = useState(turns.length - 1);
  const [preview, setPreview] = useState<{ index: number; y: number } | null>(null);
  const latest = Math.min(current, turns.length - 1);
  const selected = preview && turns[preview.index];
  const count = turns.length;
  const first = turns[0].requestId;
  const last = turns[count - 1].requestId;
  useLayoutEffect(() => {
    const pane = viewport.current;
    const column = content.current;
    if (!pane || !column) return;
    const rows = Array.from(column.querySelectorAll<HTMLElement>(":scope > [data-turn-index]"));
    articles.current = rows;
    let frame = 0;
    function measure() {
      frame = 0;
      if (!pane || !rows.length || !pane.clientHeight) return;
      if (pane.scrollHeight - pane.clientHeight - pane.scrollTop <= 2) {
        setCurrent(start + rows.length - 1);
        return;
      }
      const line = pane.getBoundingClientRect().top + Math.min(48, pane.clientHeight / 4);
      let low = 0,
        high = rows.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (rows[mid].getBoundingClientRect().top <= line) low = mid;
        else high = mid - 1;
      }
      setCurrent(start + low);
    }
    function schedule() {
      frame ||= requestAnimationFrame(measure);
    }
    // Let the transcript restore its scroll position before reading the active marker.
    if (typeof requestAnimationFrame === "function") schedule();
    else measure();
    pane.addEventListener("scroll", schedule, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    observer?.observe(pane);
    observer?.observe(column);
    return () => {
      pane.removeEventListener("scroll", schedule);
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [count, first, last, viewport, content, start]);

  useLayoutEffect(() => {
    const marks = list.current;
    if (!marks || preview) return;
    const mark = marks.children[latest] as HTMLElement | undefined;
    if (!mark) return;
    if (mark.offsetTop < marks.scrollTop) marks.scrollTop = mark.offsetTop;
    else if (mark.offsetTop + mark.offsetHeight > marks.scrollTop + marks.clientHeight)
      marks.scrollTop = mark.offsetTop + mark.offsetHeight - marks.clientHeight;
  }, [latest, preview]);
  function show(index: number, button: HTMLElement) {
    const marks = list.current;
    if (marks)
      setPreview({
        index,
        y:
          button.getBoundingClientRect().top -
          marks.getBoundingClientRect().top +
          button.offsetHeight / 2,
      });
  }
  function jump(index: number) {
    if (index < start) {
      setPreview(null);
      onEarlier?.(index);
      return;
    }
    const pane = viewport.current,
      row = articles.current[index - start];
    if (!pane || !row) return;
    pane.scrollTop += row.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
    pane.focus({ preventScroll: true });
    setPreview(null);
  }
  return (
    <nav
      className="turn-nav"
      aria-label="回合导航"
      data-open={!!selected || undefined}
      onPointerLeave={(e) => {
        if (!e.currentTarget.matches(":focus-within")) setPreview(null);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPreview(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          viewport.current?.focus({ preventScroll: true });
          setPreview(null);
        }
      }}
    >
      <div
        className="turn-nav-marks"
        ref={list}
        onScroll={() => {
          if (!preview || !list.current) return;
          const b = list.current.children[preview.index] as HTMLElement | undefined;
          if (
            !b ||
            b.offsetTop < list.current.scrollTop ||
            b.offsetTop >= list.current.scrollTop + list.current.clientHeight
          )
            setPreview(null);
          else show(preview.index, b);
        }}
      >
        {turns.map((turn, i) => (
          <button
            type="button"
            key={turn.requestId}
            aria-label={`第 ${i + 1} 轮：${turn.prompt.slice(0, 80) || "附件消息"}`}
            aria-current={i === latest ? "location" : undefined}
            tabIndex={i === (preview?.index ?? latest) ? 0 : -1}
            style={
              preview
                ? ({
                    "--turn-mark-width": Math.max(8, 27 - 6 * Math.abs(i - preview.index)) + "px",
                  } as CSSProperties)
                : undefined
            }
            onPointerEnter={(e) => show(i, e.currentTarget)}
            onFocus={(e) => show(i, e.currentTarget)}
            onKeyDown={(e) => {
              const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: count - 1 }[e.key];
              if (next === undefined) return;
              e.preventDefault();
              (
                list.current?.children[Math.max(0, Math.min(count - 1, next))] as HTMLElement
              )?.focus();
            }}
            onClick={() => jump(i)}
            data-preview={preview?.index === i || undefined}
          />
        ))}
      </div>
      {selected && preview && (
        <div className="turn-nav-preview" style={{ top: preview.y }}>
          <button
            className="turn-nav-summary"
            type="button"
            tabIndex={-1}
            onClick={() => jump(preview.index)}
          >
            <strong>{selected.prompt || "附件消息"}</strong>
            <span>{excerpt(selected) || (selected.status === "pending" ? "正在回复…" : "")}</span>
          </button>
          {selected.threadId && selected.turnId && (
            <Bookmark key={JSON.stringify([selected.threadId, selected.turnId])} turn={selected} />
          )}
        </div>
      )}
    </nav>
  );
});
