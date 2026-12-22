import { threadPinMenu as messages } from "../../locale";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { openInOfficialCodex } from "@renderer/services/workspaces/workspace";
import { pinKey, type SidebarPin, type SidebarPins } from "../../hooks/useSidebarPins";
import "./sidebar-thread-menu.css";
import { useSidebarThreadHoverCard } from "../../hooks/useSidebarThreadHoverCard";
import { SidebarThreadHoverCard } from "../sidebar/SidebarThreadHoverCard";

import { ActionMenuItems, glyphs, menuKey, type MenuAction } from "./ActionMenuItems";
import { markThreadRead, markThreadUnread, useThreadUnread } from "../../hooks/threadUnread";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

export const DeferQuickArchive = createContext(false);
export const ThreadActionsLocked = createContext(false);

export type ThreadMenuItem = MenuAction & { run: (restoreFocus: () => void) => void };
type MenuPoint = { x: number; y: number };

export function threadPinMenuItem(
  pin: SidebarPin,
  pins: SidebarPins,
  options: { beforeToggle?: () => void; header?: boolean } = {},
): ThreadMenuItem {
  const pinned = pins.keys.has(pinKey(pin));
  return {
    action: "pin",
    shortcut: "P",
    caption: pinned ? messages.unpin : messages.pin,
    label: pinned ? messages.unpin : options.header ? messages.pinChat : messages.pinThread,
    glyph: pinned ? "unpin" : "pin",
    run: (restoreFocus) => {
      (options.beforeToggle ?? restoreFocus)();
      pins.toggle(pin);
    },
  };
}

// A secondary click targets the row without activating its conversation.

export function SidebarThreadMenu({
  title,
  header = false,
  actionMode = null,
  items: baseItems,
  onOpenChange,
  handoff,
  updatedAt,
  children,
}: {
  title: string;
  header?: boolean | undefined;
  actionMode?: "rename" | "archive" | "restore" | "delete" | null;
  items: ThreadMenuItem[];
  onOpenChange?: (open: boolean) => void;
  handoff?: { path: string; threadId: string; blocked?: string };
  /** Unix timestamp in seconds. Omit when the thread has no update timestamp. */
  updatedAt?: number;
  children: ReactNode;
}) {
  // The quick action is pointer-only; keyboard users always have the full menu.
  const deferArchive = useContext(DeferQuickArchive);
  const [hovered, setHovered] = useState(false);
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [opened, setMenu] = useState<{
    point: MenuPoint | undefined;
    restoreFocus: () => void;
  } | null>(null);
  function setOpened(next: typeof opened) {
    setMenu(next);
    onOpenChange?.(next !== null);
  }
  const [showKeyboardFocus, setShowKeyboardFocus] = useState(false);
  const submittingHandoff = useRef(false);
  const [openingCodex, setOpeningCodex] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; id?: string }>();
  const [grants, setGrants] = useState<{ id: string; label: string }[]>();
  const [petMuted, setPetMuted] = useState(false);
  const grantPath = handoff?.path,
    grantThread = handoff?.threadId;
  useEffect(() => {
    setGrants(undefined);
    setPetMuted(false);
    if (!opened || !grantPath || !grantThread) return;
    let live = true;
    void getDesktopRpc()
      .then((rpc) =>
        rpc.request.listPluginGrants({ workspacePath: grantPath, threadId: grantThread }),
      )
      .then((rows) => {
        if (live) setGrants(rows);
      })
      .catch(() => {});
    void getDesktopRpc()
      .then((rpc) =>
        rpc.request.desktopPetThreadMuted({ workspacePath: grantPath, threadId: grantThread }),
      )
      .then((muted) => {
        if (live) setPetMuted(muted);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [opened, grantPath, grantThread]);
  const previewId = `${id}-preview`;
  const preview = useSidebarThreadHoverCard(
    row,
    handoff?.path,
    handoff?.threadId,
    !header && !opened && !actionMode,
  );
  const { onClickCapture: dismissPreviewOnClick, ...previewRowEvents } = preview.rowEvents;
  const unread = useThreadUnread(handoff?.path, handoff?.threadId);
  const archive = baseItems.find(({ action }) => action === "archive");

  useLayoutEffect(() => {
    // Pinned and unpinned threads share this row. Keep project-only tooltips outside it intact.
    row.current
      ?.querySelectorAll(":scope > :is(.sidebar-item-link, .sidebar-pin)[title]")
      .forEach((button) => button.removeAttribute("title"));
  }, [title, grantPath, grantThread]);

  const items: MenuAction[] = opened
    ? baseItems.filter((item) => !["archive", "delete", "fork"].includes(item.action))
    : [];
  async function copy(text: string, success: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ message: success });
    } catch {
      setFeedback({ message: "无法写入剪贴板，请手动复制：", id: text });
    }
  }
  if (opened && handoff) {
    const { path, threadId, blocked } = handoff;
    items.push({
      action: "unread",
      label: unread ? "标记为已读" : "标记为未读",
      shortcut: "U",
      run(focus) {
        focus();
        try {
          if (unread) markThreadRead(path, threadId);
          else markThreadUnread(path, threadId);
        } catch {
          setFeedback({ message: "无法保存会话的已读状态。" });
        }
      },
    });
    if (isCodexThreadId(threadId))
      items.push({
        action: "window",
        label: "在新窗口中打开",
        shortcut: "W",
        blocked,
        async run(focus) {
          focus();
          try {
            const rpc = await getDesktopRpc();
            await rpc.request.openThreadWindow(
              { workspacePath: path, threadId },
              { maxRequestTime: 60000 },
            );
          } catch (error) {
            setFeedback({ message: error instanceof Error ? error.message : "无法打开会话窗口。" });
          }
        },
      });
    const project: MenuAction[] = [
      {
        action: "copy-path",
        glyph: "project",
        label: "复制项目路径",
        run(focus) {
          focus();
          void copy(path, "已复制项目路径。");
        },
      },
    ];
    if (isCodexThreadId(threadId))
      project.push({
        action: "open-in-codex",
        glyph: "window",
        label: "在 Codex 中继续",
        blocked: openingCodex ? "正在打开 Codex…" : blocked,
        run: async (restoreFocus) => {
          restoreFocus();
          if (submittingHandoff.current) return;
          submittingHandoff.current = true;
          setOpeningCodex(true);
          setFeedback(undefined);
          try {
            await openInOfficialCodex(path, threadId);
            setFeedback({ message: "已请求打开 Codex，请在其中确认会话。" });
          } catch (error) {
            setFeedback({
              message:
                error instanceof Error && error.message
                  ? error.message
                  : "无法打开 Codex。可以复制会话 ID 后重试。",
            });
          } finally {
            submittingHandoff.current = false;
            setOpeningCodex(false);
          }
        },
      });
    if (petMuted) {
      project.push({
        action: "unmute-pet",
        glyph: "pet",
        label: "恢复此会话的桌宠通知",
        async run(focus) {
          focus();
          try {
            const rpc = await getDesktopRpc();
            await rpc.request.desktopPetThreadMuted({
              workspacePath: path,
              threadId,
              muted: false,
            });
          } catch {
            setFeedback({ message: "无法恢复桌宠通知，请重试。" });
          }
        },
      });
    }
    if (grants?.length)
      items.push({
        action: "plugin-grants",
        glyph: "edit",
        label: "会话插件授权",
        children: grants.map((grant) => ({
          action: "revoke-" + grant.id,
          label: "撤销 " + grant.label,
          async run(focus) {
            focus();
            try {
              const rpc = await getDesktopRpc();
              await rpc.request.revokePluginGrant({ workspacePath: path, threadId, id: grant.id });
              setFeedback({ message: "已撤销 " + grant.label });
            } catch {
              setFeedback({ message: "撤销失败，请重新打开菜单再试。" });
            }
          },
        })),
      });
    items.push({ action: "project", label: "项目", children: project });
    const fork = baseItems.find((item) => item.action === "fork");
    if (fork)
      items.push({ action: "fork", label: "创建聊天分支", separator: true, children: [fork] });
    items.push({
      action: "copy",
      label: "复制",
      separator: true,
      children: [
        {
          action: "copy-title",
          glyph: "copy",
          label: "复制会话名称",
          run(focus) {
            focus();
            void copy(title, "已复制会话名称。");
          },
        },
        {
          action: "copy-id",
          glyph: "copy",
          label: "复制会话 ID",
          run(focus) {
            focus();
            void copy(threadId, "已复制会话 ID。");
          },
        },
      ],
    });
  }
  if (opened && archive) items.push({ ...archive, separator: items.length > 0 });
  const remove = opened && baseItems.find((item) => item.action === "delete");
  if (remove) items.push(remove);

  function open(
    origin: HTMLButtonElement | null,
    input: "pointer" | "keyboard",
    point?: MenuPoint,
  ) {
    preview.dismiss();
    setShowKeyboardFocus(input === "keyboard");
    setOpened({
      point,
      restoreFocus: () => {
        const target = origin?.isConnected && !origin.disabled ? origin : trigger.current;
        target?.focus({ preventScroll: true });
      },
    });
  }

  useLayoutEffect(() => {
    const anchor = row.current;
    const popup = menu.current;
    if (!opened || !anchor || !popup) return;
    const bounds = anchor.getBoundingClientRect();
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    const gutter = 8;
    const gap = 4;
    const { point } = opened;
    const { offsetWidth: menuWidth, offsetHeight: menuHeight } = popup;
    const below = point?.y ?? bounds.bottom + gap;
    const above = (point?.y ?? bounds.top - gap) - menuHeight;
    const top = below + menuHeight > height - gutter && above >= gutter ? above : below;
    let left =
      getComputedStyle(anchor).direction === "rtl" ? bounds.left : bounds.right - menuWidth;
    if (point) {
      const flipped = point.x - menuWidth;
      left = point.x + menuWidth > width - gutter && flipped >= gutter ? flipped : point.x;
    }
    popup.style.left = `${Math.max(gutter, Math.min(left, width - menuWidth - gutter))}px`;
    popup.style.top = `${Math.max(gutter, Math.min(top, height - menuHeight - gutter))}px`;
    popup.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });

    function dismiss(restore: boolean) {
      setOpened(null);
      if (restore) opened?.restoreFocus();
    }
    function isInside(target: EventTarget | null) {
      return target instanceof Node && popup?.contains(target);
    }
    function outside(event: Event) {
      const target = event.target;
      if (isInside(target) || (target instanceof Node && trigger.current?.contains(target))) return;
      dismiss(event.type === "pointerdown" && Boolean(isInside(document.activeElement)));
    }
    function onScroll(event: Event) {
      if (!isInside(event.target)) dismiss(true);
    }
    function onResize() {
      dismiss(true);
    }
    const observer =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry && !entry.isIntersecting) dismiss(false);
          });
    observer?.observe(anchor);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [opened, onOpenChange]);

  return (
    <>
      <li
        ref={row}
        role={header ? "none" : undefined}
        className={
          header ? "header-thread-menu-anchor" : "sidebar-item-row sidebar-thread-menu-row"
        }
        data-renaming={actionMode === "rename" || undefined}
        data-unread={unread || undefined}

        data-menu-open={opened ? "" : undefined}
        data-thread-preview={preview.visible ? "" : undefined}
        {...previewRowEvents}
        onPointerEnter={(event) => {
          if (deferArchive && event.pointerType !== "touch") setHovered(true);
          previewRowEvents.onPointerEnter(event);
        }}
        onPointerLeave={(event) => {
          if (deferArchive) setHovered(false);
          previewRowEvents.onPointerLeave(event);
        }}
        onClickCapture={(event) => {
          dismissPreviewOnClick();
          if (
            unread &&
            handoff &&
            (event.target as Element).closest(".sidebar-item-link:enabled[aria-current=true]")
          )
            markThreadRead(handoff.path, handoff.threadId);
        }}
        onContextMenu={(event) => {
          if (actionMode || (event.target as Element).closest("dialog")) return;
          event.preventDefault();
          event.stopPropagation();
          const pointer =
            event.button === 2 ||
            ("pointerType" in event.nativeEvent && Boolean(event.nativeEvent.pointerType));
          open(
            event.currentTarget.querySelector<HTMLButtonElement>(".sidebar-item-link:enabled"),
            pointer ? "pointer" : "keyboard",
            pointer ? { x: event.clientX, y: event.clientY } : undefined,
          );
        }}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          const origin = (event.target as Element).closest<HTMLButtonElement>("button");
          if (origin?.parentElement !== event.currentTarget) return;
          event.preventDefault();
          event.stopPropagation();
          open(origin, "keyboard");
        }}
      >
        {children}
        {archive && !header && (!deferArchive || hovered || preview.visible) && (
          <ThreadActionsLocked.Consumer>
            {(locked) => (
              <button
                type="button"
                className="sidebar-thread-archive"
                tabIndex={-1}
                aria-label={archive.label}
                aria-haspopup="dialog"
                disabled={locked || Boolean(archive.blocked)}
                onClick={() => {
                  if (locked || archive.blocked) return;
                  // Reuse the guarded confirmation action from the full menu, never the mutation.
                  archive.run(() => {
                    const target =
                      row.current?.querySelector<HTMLButtonElement>(".sidebar-item-link:enabled") ??
                      trigger.current;
                    target?.focus({ preventScroll: true });
                  });
                }}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d={glyphs.archive} />
                </svg>
              </button>
            )}
          </ThreadActionsLocked.Consumer>
        )}
        <button
          ref={trigger}
          type="button"
          className="sidebar-thread-more"
          data-hover-tag={header ? "当前聊天操作" : undefined}
          aria-label={`${header ? "当前聊天操作" : "更多会话操作"}：${title}`}
          aria-haspopup="menu"
          aria-expanded={Boolean(opened)}
          aria-controls={opened ? id : undefined}
          aria-describedby={preview.visible ? previewId : undefined}
          onClick={(event) => {
            if (opened) setOpened(null);
            else open(trigger.current, event.detail === 0 ? "keyboard" : "pointer");
          }}
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <circle cx="3" cy="8" r="1.25" />
            <circle cx="8" cy="8" r="1.25" />
            <circle cx="13" cy="8" r="1.25" />
          </svg>
        </button>
        {handoff && (
          <span role="status" className="sidebar-thread-action-feedback">
            {feedback?.message}
            {feedback?.id && <code>{feedback.id}</code>}
          </span>
        )}
      </li>
      {preview.visible && handoff && (
        <SidebarThreadHoverCard
          id={previewId}
          anchor={row}
          card={preview.card}
          title={title}
          path={handoff.path}
          updatedAt={updatedAt}
          onPointerLeave={(event) => preview.onCardLeave(event)}
        />
      )}
      {opened &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={`会话操作：${title}`}
            className="sidebar-thread-menu"
            data-keyboard-focus={showKeyboardFocus ? "" : undefined}
            onPointerDown={() => setShowKeyboardFocus(false)}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.key === "Escape" || event.key === "Tab") {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                }
                opened.restoreFocus();
                setOpened(null);
                return;
              }
              setShowKeyboardFocus(true);
              menuKey(event, items);
            }}
          >
            <ActionMenuItems
              id={id}
              items={items}
              choose={(item) => {
                if (item.blocked || !item.run) return;
                setOpened(null);
                item.run(opened.restoreFocus);
              }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
