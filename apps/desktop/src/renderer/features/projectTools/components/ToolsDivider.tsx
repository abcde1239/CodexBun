import { messages } from "../locale";
import { useLayoutEffect, useRef, useState } from "react";
const widthKey = "codexBun.tools.widthPx";
// CSS clamps the saved preference on smaller windows without overwriting it.
export function ToolsDivider({ onExpand }: { onExpand?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; start: number; width: number; preference: string } | null>(
    null,
  );
  const [range, setRange] = useState({ min: 260, max: 260, value: 260 });
  function limits() {
    const el = ref.current!;
    const room = el.parentElement!.clientWidth - el.offsetWidth;
    return { min: 260, max: Math.max(260, room - 300) };
  }
  function measure() {
    const el = ref.current;
    if (!el?.offsetWidth) return;
    const { min, max } = limits();
    const value = Math.round(el.nextElementSibling!.getBoundingClientRect().width);
    setRange((old) =>
      old.min === min && old.max === max && old.value === value ? old : { min, max, value },
    );
  }
  function cancelDrag() {
    const d = drag.current;
    const divider = ref.current;
    if (!d || !divider) return;
    drag.current = null;
    divider.parentElement!.style.setProperty("--tools-width", d.preference);
    if (divider.hasPointerCapture?.(d.id)) divider.releasePointerCapture(d.id);
    measure();
  }
  useLayoutEffect(() => {
    const el = ref.current!,
      host = el.parentElement!;
    try {
      const saved = Number(localStorage.getItem(widthKey));
      if (Number.isFinite(saved) && saved >= 260)
        host.style.setProperty("--tools-width", `${saved}px`);
    } catch {
      /* storage optional */
    }
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(host);
    ro?.observe(el.nextElementSibling!);
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
    }
    window.addEventListener("blur", cancelDrag);
    window.addEventListener("keydown", escape, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("blur", cancelDrag);
      window.removeEventListener("keydown", escape, true);
      if (drag.current) host.style.setProperty("--tools-width", drag.current.preference);
      drag.current = null;
    };
  }, []);
  function apply(value: number) {
    const host = ref.current!.parentElement!;
    const { min, max } = limits();
    const width = Math.round(Math.min(max, Math.max(min, value)));
    host.style.setProperty("--tools-width", `${width}px`);
    setRange((old) =>
      old.min === min && old.max === max && old.value === width ? old : { min, max, value: width },
    );
  }
  function save() {
    try {
      const val = ref.current!.parentElement!.style.getPropertyValue("--tools-width");
      if (val) localStorage.setItem(widthKey, String(parseFloat(val)));
      else localStorage.removeItem(widthKey);
    } catch {
      /* storage optional */
    }
  }
  return (
    <div
      ref={ref}
      role="separator"
      aria-label={messages.resizeSidebar}
      aria-orientation="vertical"
      aria-controls="project-tools-panel"
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      aria-valuenow={range.value}
      aria-valuetext={messages.pixelWidth(range.value)}
      tabIndex={0}
      className="tools-divider"
      data-hover-tag={onExpand ? messages.resizeOrExpandHint : messages.resizeHint}
      onDoubleClick={() => {
        ref.current!.parentElement!.style.removeProperty("--tools-width");
        measure();
        save();
      }}
      onPointerDown={(e) => {
        if (drag.current || !e.isPrimary || e.button !== 0) return;
        drag.current = {
          id: e.pointerId,
          start: e.clientX,
          width: e.currentTarget.nextElementSibling!.getBoundingClientRect().width,
          preference: e.currentTarget.parentElement!.style.getPropertyValue("--tools-width"),
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId) return;
        const width = d.width + d.start - e.clientX;
        if (onExpand && e.clientX < d.start && width >= limits().max) {
          drag.current = null;
          e.currentTarget.parentElement!.style.setProperty("--tools-width", d.preference);
          onExpand();
          return;
        }
        apply(width);
      }}
      onPointerUp={(event) => {
        if (drag.current?.id !== event.pointerId) return;
        drag.current = null;
        save();
      }}
      onPointerCancel={(event) => {
        if (drag.current?.id === event.pointerId) cancelDrag();
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.id === event.pointerId) cancelDrag();
      }}
      onKeyDown={(e) => {
        const { min, max } = limits();
        const step = e.shiftKey ? 64 : 16;
        const next = {
          Home: min,
          End: max,
          ArrowLeft: range.value + step,
          ArrowRight: range.value - step,
        }[e.key];
        if (next !== undefined) {
          e.preventDefault();
          if (onExpand && (e.key === "End" || e.key === "ArrowLeft") && next >= max) {
            onExpand();
            return;
          }
          apply(next);
          save();
        }
      }}
    />
  );
}
