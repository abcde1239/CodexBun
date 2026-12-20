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
    return () => ro?.disconnect();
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
        if (!e.isPrimary || e.button !== 0) return;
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
      onLostPointerCapture={() => {
        if (drag.current) save();
        drag.current = null;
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
