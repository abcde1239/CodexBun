import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ActionMenuItems, menuKey, type MenuAction } from "./ActionMenuItems";
import "./sidebar-thread-menu.css";

export type ContextActionMenuAnchor = {
  button: HTMLButtonElement;
  point?: { x: number; y: number };
};

export function ContextActionMenu({
  anchor,
  items,
  onDismiss,
  label,
  textOnly,
}: {
  anchor: { button: HTMLElement; point?: ContextActionMenuAnchor["point"] };
  items: MenuAction[];
  onDismiss: () => void;
  label: string;
  textOnly?: boolean;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const [keyboard, setKeyboard] = useState(!anchor.point);
  useLayoutEffect(() => {
    const popup = menu.current!;
    const { button, point } = anchor;
    const bounds = button.getBoundingClientRect();
    const x = point?.x ?? bounds.left;
    const y = point?.y ?? bounds.bottom;
    const edge = 8;
    const { offsetWidth: width, offsetHeight: height } = popup;
    popup.style.left = Math.max(edge, Math.min(x, innerWidth - width - edge)) + "px";
    popup.style.top = Math.max(edge, Math.min(y, innerHeight - height - edge)) + "px";
    popup.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });

    function outside(event: Event) {
      if (event.target instanceof Node && !popup.contains(event.target)) onDismiss();
    }
    function scroll(event: Event) {
      if (event.target instanceof Node && event.target.contains(button)) onDismiss();
    }
    function resize() {
      onDismiss();
      button.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", resize);
    window.addEventListener("blur", onDismiss);
    document.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", resize);
      window.removeEventListener("blur", onDismiss);
      document.removeEventListener("scroll", scroll, true);
    };
  }, [anchor, onDismiss]);

  function restoreFocus() {
    anchor.button.focus({ preventScroll: true });
  }
  return createPortal(
    <div
      ref={menu}
      id={id}
      className="sidebar-thread-menu"
      role="menu"
      aria-label={label}
      data-text-only={textOnly || undefined}
      data-keyboard-focus={keyboard || undefined}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={() => setKeyboard(false)}
      onKeyDown={(event) => {
        if (event.key === "Escape" || event.key === "Tab") {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
          }
          restoreFocus();
          onDismiss();
          return;
        }
        setKeyboard(true);
        menuKey(event, items);
      }}
    >
      <ActionMenuItems
        id={id}
        items={items}
        choose={(item) => {
          onDismiss();
          restoreFocus();
          item.run?.(restoreFocus);
        }}
      />
    </div>,
    anchor.button.closest("dialog") ?? document.body,
  );
}
