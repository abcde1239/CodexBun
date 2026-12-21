import { applicationMenu as text } from "../../locale";
import { useEffect, useLayoutEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import {
  canCopyMenuSelection,
  copyMenuSelection,
  readMenuEditContext,
  selectAllMenuText,
} from "../../utils/ApplicationMenuEdit";
import {
  getWindowAriaShortcuts,
  getWindowShortcutLabel,
  defaultWindowShortcutBindings,
  isWindowShortcutInputIgnored,
  type WindowShortcutBindings,
  windowCommandLabels,
  getWindowCommandForShortcut,
  type WindowCommand,
  type WindowCommandId,
  type WindowCommands,
} from "../../utils/windowCommands";
import "./ApplicationMenu.css";

type MenuId = "file" | "edit" | "view" | "help";
type Item = WindowCommand & {
  id: WindowCommandId | "closeWindow" | "copy" | "selectAll";
  label: string;
  shortcut?: string;
  ariaShortcut?: string;
};
type Menu = { id: MenuId; items: Item[] };

export function ApplicationMenu({
  commands,
  shortcutBindings = defaultWindowShortcutBindings,
  onCloseWindow,
  onError,
}: {
  commands: WindowCommands;
  shortcutBindings?: WindowShortcutBindings;
  onCloseWindow: () => void;
  onError: (message: string) => void;
}) {
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<MenuId | null>(null);
  const [current, setCurrent] = useState<MenuId>("file");
  const [edit, setEdit] = useState<ReturnType<typeof readMenuEditContext>>({});
  function items(...ids: WindowCommandId[]): Item[] {
    return ids.flatMap((key) =>
      commands[key]
        ? [
            {
              ...commands[key],
              id: key,
              label: windowCommandLabels[key],
              shortcut: getWindowShortcutLabel(key, shortcutBindings),
              ariaShortcut: getWindowAriaShortcuts(key, shortcutBindings),
            },
          ]
        : [],
    );
  }
  const configuredMenus: Menu[] = [
    {
      id: "file",
      items: [
        ...items("newChat", "openFolder", "openSettings"),
        { id: "closeWindow", label: text.closeWindow, shortcut: "Alt+F4", run: onCloseWindow },
      ],
    },
    {
      id: "edit",
      items: [
        {
          id: "copy",
          label: text.copy,
          shortcut: "Ctrl+C",
          enabled: canCopyMenuSelection(edit),
          run: () => {
            if (!copyMenuSelection(edit)) onError(text.copyFailed);
          },
        },
        {
          id: "selectAll",
          label: text.selectAll,
          shortcut: "Ctrl+A",
          enabled: Boolean(edit.editor?.isConnected),
          run: () => selectAllMenuText(edit),
        },
      ],
    },
    { id: "view", items: items("goBack", "goForward") },
    { id: "help", items: items("openHelp") },
  ];
  const menus = configuredMenus.filter((menu) => menu.items.length);
  // Capture the source selection before titlebar buttons take focus. Crossing
  // between menu titles must not replace it with a selection from the menu.
  function remember(target: EventTarget | null) {
    if (target instanceof Element && !bar.current?.contains(target))
      setEdit(readMenuEditContext(target));
  }
  useLayoutEffect(() => {
    const popup = bar.current?.querySelector<HTMLElement>(".application-menu-popup");
    if (!popup) return;
    function fit() {
      if (!popup) return;
      const left = popup.parentElement!.getBoundingClientRect().left;
      const rightLimit = window.innerWidth - popup.offsetWidth - 4;
      popup.style.left = `${Math.max(4, Math.min(left, rightLimit)) - left}px`;
    }
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dismiss = () => setOpen(null);
    const outside = (event: Event) => {
      if (event.target instanceof Node && !bar.current?.contains(event.target)) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("blur", dismiss);
    };
  }, [open]);

  function trigger(index: number) {
    return bar.current?.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]')[index];
  }
  function keydown(event: KeyboardEvent<HTMLDivElement>, index: number) {
    if (isWindowShortcutInputIgnored(event.nativeEvent)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) {
      // Leave dispatch and preventDefault exclusively to App.
      const id = getWindowCommandForShortcut(event.nativeEvent, shortcutBindings);
      if (open && id && commands[id] && commands[id].enabled !== false) {
        trigger(index)?.focus({ preventScroll: true });
        setOpen(null);
      }
      return;
    }
    const menuId = menus[index]!.id;
    const key = event.key;
    if (key === "Escape" || key === "Tab") {
      if (!open) return;
      trigger(index)?.focus();
      setOpen(null);
      if (key === "Tab") return; // Continue native traversal from the trigger.
    } else if (event.shiftKey) return;
    else if (key === "ArrowRight" || key === "ArrowLeft") {
      const next = (index + (key === "ArrowRight" ? 1 : menus.length - 1)) % menus.length;
      setCurrent(menus[next]!.id);
      setOpen(menus[next]!.id);
      trigger(next)?.focus();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
      if (open !== menuId) flushSync(() => setOpen(menuId));
      const buttons = Array.from(
        bar.current!.querySelectorAll<HTMLButtonElement>('[role="menu"] button'),
      );
      const active = buttons.findIndex((button) => button === document.activeElement);
      const last = buttons.length - 1;
      const next =
        key === "Home"
          ? 0
          : key === "End"
            ? last
            : key === "ArrowDown"
              ? (active + 1) % buttons.length
              : active <= 0
                ? last
                : active - 1;
      buttons[next]?.focus();
    } else return; // Buttons already implement Enter/Space.
    event.preventDefault();
    event.stopPropagation();
  }
  async function invoke(item: Item, index: number) {
    if (item.enabled === false) return;
    trigger(index)?.focus({ preventScroll: true });
    setOpen(null);
    try {
      await item.run();
    } catch {
      onError(text.commandFailed(item.label));
    }
  }
  return (
    <div
      className="application-menu"
      ref={bar}
      role="menubar"
      aria-label={text.menu}
      onPointerDownCapture={() => remember(document.activeElement)}
      onFocusCapture={(event) => remember(event.relatedTarget)}
    >
      {menus.map(({ id: menuId, items: entries }, index) => (
        <div
          className="application-menu-group"
          role="none"
          key={menuId}
          onKeyDown={(event) => keydown(event, index)}
        >
          <button
            type="button"
            role="menuitem"
            id={`${id}-trigger-${index}`}
            aria-haspopup="menu"
            aria-expanded={open === menuId}
            aria-controls={open === menuId ? `${id}-popup-${index}` : undefined}
            tabIndex={current === menuId ? 0 : -1}
            className="application-menu-trigger"
            onFocus={() => setCurrent(menuId)}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse" && open && open !== menuId) {
                setOpen(menuId);
                trigger(index)?.focus({ preventScroll: true });
              }
            }}
            onClick={(event) => {
              if (event.detail === 0) {
                flushSync(() => setOpen(menuId));
                bar.current?.querySelector<HTMLButtonElement>('[role="menu"] button')?.focus();
              } else setOpen(open === menuId ? null : menuId);
            }}
          >
            {text.titles[menuId]}
          </button>
          {open === menuId && (
            <div
              role="menu"
              className="application-menu-popup"
              id={`${id}-popup-${index}`}
              aria-labelledby={`${id}-trigger-${index}`}
            >
              {entries.map((item) => (
                <button
                  type="button"
                  role="menuitem"
                  key={item.id}
                  data-separate={(item.id === "closeWindow" && entries.length > 1) || undefined}
                  tabIndex={-1}
                  aria-keyshortcuts={item.ariaShortcut}
                  aria-disabled={item.enabled === false || undefined}
                  title={item.enabled === false ? item.disabledReason : undefined}
                  onClick={() => void invoke(item, index)}
                >
                  <span>{item.label}</span>
                  {item.shortcut && <kbd aria-hidden="true">{item.shortcut}</kbd>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
