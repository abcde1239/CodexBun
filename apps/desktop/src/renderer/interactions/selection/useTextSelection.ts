import { guardResourceDrags } from "../pointer/guardResourceDrags";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { messageAt, selectionSnapshot, quoteDragType } from "./selectionSnapshot";
type Snapshot = NonNullable<ReturnType<typeof selectionSnapshot>>;
type Popup =
  | { kind: "bar"; selected: Snapshot }
  | {
      kind: "menu";
      selected?: Snapshot;
      body: HTMLElement;
      anchor: { button: HTMLElement; point: { x: number; y: number } };
    };

export function useTextSelection(viewport: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [popup, setPopup] = useState<Popup>();

  const bar = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(() => setPopup(undefined), []);

  useEffect(() => {
    const pane = viewport.current;
    if (!pane) return;
    const release = (event: MouseEvent) => {
      if (
        !enabled ||
        event.button !== 0 ||
        event.defaultPrevented ||
        !messageAt(pane, event.target)
      )
        return;
      const selected = selectionSnapshot(pane);
      if (selected) setPopup({ kind: "bar", selected });
    };
    const context = (event: MouseEvent) => {
      const body = messageAt(pane, event.target);
      if (!body || event.defaultPrevented || event.shiftKey) return;
      const selected = selectionSnapshot(pane);
      // Keep native copy available for cross-message selections we cannot quote.
      if (selected ? selected.body !== body : !pane.ownerDocument.getSelection()?.isCollapsed)
        return;
      event.preventDefault();
      setPopup({
        kind: "menu",
        body,
        selected,
        anchor: { button: pane, point: { x: event.clientX, y: event.clientY } },
      });
    };
    const dragStart = (event: DragEvent) => {
      if (!event.dataTransfer || event.defaultPrevented) return;
      const selected = selectionSnapshot(pane);
      if (!selected || selected.body !== messageAt(pane, event.target)) return;
      event.dataTransfer.setData(quoteDragType, selected.text);
      event.dataTransfer.effectAllowed = "copy";
      dismiss();
    };
    pane.addEventListener("dragstart", dragStart);
    const releaseGuard = guardResourceDrags(pane);
    pane.addEventListener("mouseup", release);
    pane.addEventListener("contextmenu", context);
    return () => {
      pane.removeEventListener("dragstart", dragStart);
      releaseGuard();
      pane.removeEventListener("mouseup", release);
      pane.removeEventListener("contextmenu", context);
    };
  }, [viewport, enabled, dismiss]);
  useLayoutEffect(() => {
    if (!popup) return;
    const pane = viewport.current;
    if (!pane) return;
    const doc = pane.ownerDocument;
    if (popup.kind === "bar") {
      const element = bar.current;
      if (!element || !enabled) {
        dismiss();
        return;
      }
      const rect = popup.selected.range.getBoundingClientRect();
      const bounds = pane.getBoundingClientRect();
      const top = Math.max(rect.top, bounds.top),
        bottom = Math.min(rect.bottom, bounds.bottom);
      const { offsetWidth: w, offsetHeight: h } = element;
      const y = top >= h + 12 ? top - h - 6 : bottom + 6;
      element.style.left = `${Math.max(6, Math.min(rect.left, innerWidth - w - 6))}px`;
      element.style.top = `${Math.max(6, Math.min(y, innerHeight - h - 6))}px`;
    }
    function outside(e: Event) {
      if (!bar.current?.contains(e.target as Node)) dismiss();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.isComposing) {
        e.stopPropagation();
        e.preventDefault();
        dismiss();
      }
    }
    function changed() {
      const selection = doc.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed || selection.getRangeAt(0) !== docRange)
        dismiss();
    }
    const current = doc.getSelection();
    const docRange = current?.rangeCount ? current.getRangeAt(0) : null;
    if (popup.kind === "bar") {
      doc.addEventListener("pointerdown", outside, true);
      doc.addEventListener("focusin", outside);
      doc.addEventListener("keydown", escape, true);
      doc.addEventListener("selectionchange", changed);
    }
    pane.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    return () => {
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("focusin", outside);
      doc.removeEventListener("keydown", escape, true);
      doc.removeEventListener("selectionchange", changed);
      pane.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
    };
  }, [popup, enabled, viewport, dismiss]);
  return { popup, bar, dismiss };
}
