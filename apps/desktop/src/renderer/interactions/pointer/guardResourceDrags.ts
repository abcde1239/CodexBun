// Native buttons may still dispatch click after a drag that ends on the same button.
// Observe only message resources. Never capture the pointer or cancel text selection.
const resource =
  ".markdown-web-link, .markdown-project-file, .reply-image-preview, .user-attachment-image";
const slop = 5;
export function guardResourceDrags(pane: HTMLElement) {
  let start: { button: Element; x: number; y: number; id: number; moved: boolean } | undefined;
  function down(event: PointerEvent) {
    reset();
    if (!event.isPrimary || event.button !== 0 || event.pointerType !== "mouse") return;
    const button = event.target instanceof Element && event.target.closest(resource);
    if (!button) return;
    start = { button, x: event.clientX, y: event.clientY, id: event.pointerId, moved: false };
    pane.addEventListener("pointermove", move, true);
    pane.ownerDocument.addEventListener("pointerup", up, true);
  }
  function move(event: PointerEvent) {
    if (!start || start.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > slop) {
      start.moved = true;
      pane.removeEventListener("pointermove", move, true);
    }
  }
  function up(event: PointerEvent) {
    if (!start || event.pointerId !== start.id) return;
    if (!(event.target instanceof Node) || !start.button.contains(event.target)) reset();
  }
  function reset() {
    pane.ownerDocument.removeEventListener("pointerup", up, true);
    start = undefined;
    pane.removeEventListener("pointermove", move, true);
  }
  function click(event: MouseEvent) {
    const gesture = start;
    reset();
    if (
      !gesture ||
      event.detail === 0 ||
      !(event.target instanceof Node) ||
      !gesture.button.contains(event.target)
    )
      return;
    if (gesture.moved || Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > slop) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  pane.addEventListener("pointerdown", down, true);
  pane.addEventListener("pointercancel", reset, true);
  pane.addEventListener("click", click, true);
  return () => {
    reset();
    pane.removeEventListener("pointerdown", down, true);
    pane.removeEventListener("pointercancel", reset, true);
    pane.removeEventListener("click", click, true);
  };
}
