import { useLayoutEffect, useRef, useState } from "react";
export const zoomLevels = [25, 50, 75, 100, 125, 150, 200, 300, 400];
export function useImageViewport(src: string) {
  const [zoom, setZoom] = useState("fit");
  const viewport = useRef<HTMLDivElement>(null);
  const pivot = useRef<{ x: number; y: number; u: number; v: number }>(null);
  useLayoutEffect(() => {
    const pane = viewport.current;
    const image = pane?.querySelector("img");
    if (!pane || !image) return;
    pane.focus({ preventScroll: true });
    function wheel(e: WheelEvent) {
      if (!image || !image.naturalWidth || !e.deltaY || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const rect = image.getBoundingClientRect();
      const percent = (rect.width / image.naturalWidth) * 100;
      const next =
        e.deltaY < 0
          ? zoomLevels.find((n) => n > percent + 0.1)
          : zoomLevels.findLast((n) => n < percent - 0.1);
      if (next === undefined || !rect.width || !rect.height) return;
      pivot.current = {
        x: e.clientX,
        y: e.clientY,
        u: (e.clientX - rect.left) / rect.width,
        v: (e.clientY - rect.top) / rect.height,
      };
      setZoom(String(next));
    }
    pane.addEventListener("wheel", wheel, { passive: false });
    return () => pane.removeEventListener("wheel", wheel);
  }, [src]);
  useLayoutEffect(() => {
    const pane = viewport.current;
    const image = pane?.querySelector("img");
    if (!pane || !image) return;
    const center = () => {
      pane.scrollLeft = (pane.scrollWidth - pane.clientWidth) / 2;
      pane.scrollTop = (pane.scrollHeight - pane.clientHeight) / 2;
    };
    const anchor = pivot.current;
    pivot.current = null;
    if (anchor) {
      const rect = image.getBoundingClientRect();
      pane.scrollLeft += rect.left + anchor.u * rect.width - anchor.x;
      pane.scrollTop += rect.top + anchor.v * rect.height - anchor.y;
    } else center();
    image.addEventListener("load", center);
    return () => image.removeEventListener("load", center);
  }, [zoom, src]);
  const drag = useRef<{ id: number; x: number; y: number }>(null);
  return {
    viewport,
    zoom,
    setZoom,
    gestures: {
      onDoubleClick: () => setZoom((z) => (z === "fit" ? "100" : "fit")),
      onPointerDown: (event: React.PointerEvent<HTMLImageElement>) => {
        const pane = viewport.current;
        if (
          event.button !== 0 ||
          !event.isPrimary ||
          !pane ||
          event.pointerType !== "mouse" ||
          (pane.scrollWidth <= pane.clientWidth && pane.scrollHeight <= pane.clientHeight)
        )
          return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          id: event.pointerId,
          x: pane.scrollLeft + event.clientX,
          y: pane.scrollTop + event.clientY,
        };
      },
      onPointerMove: (event: React.PointerEvent<HTMLImageElement>) => {
        if (!viewport.current || drag.current?.id !== event.pointerId) return;
        viewport.current.scrollLeft = drag.current.x - event.clientX;
        viewport.current.scrollTop = drag.current.y - event.clientY;
      },
      onLostPointerCapture: () => {
        drag.current = null;
      },
    },
  };
}
