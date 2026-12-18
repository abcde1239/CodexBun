import { ChevronIcon } from "../ChevronIcon";
import { Fragment, useLayoutEffect, useRef, useState } from "react";

export type MenuAction = {
  action: string;
  label: string;
  caption?: string;
  shortcut?: string;
  glyph?: string;
  blocked?: string | undefined;
  separator?: boolean;
  danger?: boolean;
  children?: MenuAction[];
  run?: (restoreFocus: () => void) => void;
};

export const glyphs: Record<string, string> = {
  pet: "M8 1.5c-2.6 0-5.5 4.3-5.5 8A5.1 5.1 0 0 0 8 14.7a5.1 5.1 0 0 0 5.5-5.2c0-3.7-2.9-8-5.5-8ZM6.3 8.4v.8m3.4-.8v.8",
  rename:
    "m9.8 3.3 2.9 2.9M3 13l3.4-.7 6.7-6.7a1.2 1.2 0 0 0 0-1.7l-1-1a1.2 1.2 0 0 0-1.7 0L3.7 9.6 3 13Z",
  pin: "m9 2 5 5-2 1-3 3v2l-2-1-3-3 2-1 3-4zM6 10l-4 4",
  unpin: "m9 2 5 5-2 1-1 1M6 5 4 8l-1 1 4 3 1 1v-2m-2-1-4 4M2 2l12 12",
  archive: "M3.5 6v6.5h9V6m-10-3h11v3h-11zm4 5.5h3",
  window:
    "M7 12H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1M4.5 5.5h.1m2.4 0h.1M12 8v6m-3-3h6",
  copy: "M5.5 5.5h7.5V13H5.5zm-2.5 5V3h7.5",
  add: "M8 3v10M3 8h10",
  up: "M8 13V3M4 7l4-4 4 4",
  down: "M8 3v10M4 9l4 4 4-4",
  reload: "M13.5 3v4h-4m4-.2A5.8 5.8 0 1 0 13 11",
  link: "m6.4 9.6 3.2-3.2M7 11.7l-1 1a2.5 2.5 0 0 1-3.5-3.5l2-2a2.5 2.5 0 0 1 3.5 0m1-2.9 1-1a2.5 2.5 0 0 1 3.5 3.5l-2 2a2.5 2.5 0 0 1-3.5 0",
  unread: "M1 8q7-11 14 0Q8 19 1 8Zm9 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  project: "M2 12V4h4l2 2h6v3M2 8h9m-1 4h5m-2-2 2 2-2 2",
  file: "M4 2h5l3 3v9H4zM9 2v4h3",
  fork: "M2 8h5l6-6m-4 0h4v4m-6 2 6 6m-4 0h4v-4",
  delete: "M2 4h12M6 4V2h4v2M4 6l1 8h6l1-8M7 7v4m2-4v4",
  remove: "m3 3 10 10m0-10L3 13",
  edit: "M9 2h-2l-.5 2-2 .8-1.6-.5-1 2 1.4 1.4v1.6l-1.4 1.4 1 2 2-.5 1.6.8.5 2h2l.5-2 1.6-.8 2 .5 1-2L13 9.3V7.7l1.2-1.4-1-2-1.6.5-2-.8ZM10 8a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
};

export function ActionMenuItems({
  items,
  choose,
  id,
}: {
  items: MenuAction[];
  choose: (item: MenuAction) => void;
  id: string;
}) {
  const [sub, setSub] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const parent = useRef<HTMLButtonElement | null>(null);
  const keyboardOpen = useRef(false);
  const group = items.find((item) => item.action === sub);
  useLayoutEffect(() => {
    const element = panel.current;
    const button = parent.current;
    if (!element || !button) return;
    const rect = button.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = element;
    element.style.left =
      Math.max(
        8,
        Math.min(
          rect.right + width + 8 <= innerWidth ? rect.right : rect.left - width,
          innerWidth - width - 8,
        ),
      ) + "px";
    element.style.top = Math.max(8, Math.min(rect.top, innerHeight - height - 8)) + "px";
    if (keyboardOpen.current) element.querySelector<HTMLButtonElement>("button")?.focus();
  }, [sub]);
  function entry(item: MenuAction, nested = false) {
    const reason = id + "-" + item.action + "-reason";
    return (
      <Fragment key={item.action}>
        {item.separator && <div role="separator" />}
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          aria-label={item.label}
          aria-haspopup={item.children ? "menu" : undefined}
          aria-expanded={item.children ? item.action === sub : undefined}
          aria-disabled={item.blocked ? true : undefined}
          aria-describedby={item.blocked ? reason : undefined}
          data-danger={item.danger || undefined}
          onPointerEnter={(event) => {
            if (nested || event.pointerType === "touch") return;
            parent.current = event.currentTarget;
            keyboardOpen.current = false;
            setSub(item.children ? item.action : undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowRight" && item.children) {
              event.preventDefault();
              event.stopPropagation();
              parent.current = event.currentTarget;
              keyboardOpen.current = true;
              setSub(item.action);
              panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
            }
            if (nested && (event.key === "ArrowLeft" || event.key === "Escape")) {
              event.preventDefault();
              event.stopPropagation();
              parent.current?.focus();
              setSub(undefined);
            }
          }}
          onClick={(event) => {
            if (item.blocked) return;
            if (item.children) {
              parent.current = event.currentTarget;
              keyboardOpen.current = true;
              setSub(item.action);
              panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
            } else choose(item);
          }}
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={glyphs[item.glyph ?? item.action]} />
          </svg>
          <span>
            {item.caption ?? item.label}
            {item.blocked && (
              <span id={reason} className="sidebar-thread-menu-reason">
                {item.blocked}
              </span>
            )}
          </span>
          <small aria-hidden="true">{item.children ? <ChevronIcon /> : item.shortcut}</small>
        </button>
      </Fragment>
    );
  }
  return (
    <>
      {items.map((item) => entry(item))}
      {group?.children && (
        <div
          ref={panel}
          role="menu"
          aria-label={group.label}
          className="sidebar-thread-menu"
          data-keyboard-focus=""
          onKeyDown={(event) => menuKey(event, group.children!)}
        >
          {group.children.map((item) => entry(item, true))}
        </div>
      )}
    </>
  );
}

// Handle navigation within the nearest menu, including its letter shortcuts.
export function menuKey(event: React.KeyboardEvent<HTMLElement>, items: MenuAction[]) {
  const target = event.target as HTMLElement;
  const menu = target.closest('[role="menu"]');
  if (!menu) return;
  const buttons = Array.from(
    menu.querySelectorAll<HTMLButtonElement>(':scope > [role="menuitem"]'),
  );
  const index = buttons.indexOf(target as HTMLButtonElement);
  const shortcut = items.find((item) => item.shortcut === event.key.toUpperCase());
  if (shortcut && !event.altKey && !event.ctrlKey && !event.metaKey) {
    event.preventDefault();
    buttons.find((button) => button.getAttribute("aria-label") === shortcut.label)?.click();
    return;
  }
  const direction = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
  if (!direction && event.key !== "End" && event.key !== "Home") return;
  event.preventDefault();
  event.stopPropagation();
  buttons[
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? buttons.length - 1
        : (index + direction + buttons.length) % buttons.length
  ]?.focus();
}
