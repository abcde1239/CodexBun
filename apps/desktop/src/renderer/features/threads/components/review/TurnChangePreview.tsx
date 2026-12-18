import { useLayoutEffect, useRef } from "react";
import type { EditedFile } from "../../utils/turnChanges";
import { ReviewCode } from "./ReviewCode";

export function TurnChangePreview({
  file,
  anchor,
  onDismiss,
  counts,
}: {
  file: EditedFile;
  anchor: HTMLButtonElement;
  onDismiss: () => void;
  counts: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const preview = ref.current!;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const margin = 8;
      if (rect.bottom < 0 || rect.top > window.innerHeight || !anchor.isConnected) {
        onDismiss();
        return;
      }
      const above = rect.top - margin;
      const below = window.innerHeight - rect.bottom - margin;
      const placeAbove = above >= 320 || above >= below;
      const width = Math.min(840, window.innerWidth - margin * 2);
      Object.assign(preview.style, {
        width: width + "px",
        maxHeight: Math.max(0, placeAbove ? above : below) + "px",
        left: Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin)) + "px",
        top: placeAbove ? "auto" : rect.bottom + "px",
        bottom: placeAbove ? window.innerHeight - rect.top + "px" : "auto",
      });
    };
    const scroll = (event: Event) => {
      if (!(event.target instanceof Node && preview.contains(event.target))) position();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (preview.contains(document.activeElement)) anchor.focus({ preventScroll: true });
      onDismiss();
    };
    preview.showPopover?.();
    position();
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", position);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("keydown", escape, true);
    };
  }, [anchor, onDismiss]);
  const extension = /\.([\w]{1,6})$/u.exec(file.path)?.[1] ?? "";
  return (
    <div
      ref={ref}
      popover="manual"
      className="turn-change-preview"
      role="region"
      aria-label={file.path + " 的变更预览"}
    >
      <header>
        <bdi>{file.path}</bdi>
        {counts}
      </header>
      {file.changes.map((change, i) => (
        <ReviewCode key={i} change={change} extension={extension} />
      ))}
    </div>
  );
}
