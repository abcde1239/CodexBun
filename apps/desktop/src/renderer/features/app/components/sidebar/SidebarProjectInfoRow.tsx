import { Notification } from "@renderer/features/app/components/Notification";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ActionMenuItems, menuKey, type MenuAction } from "../menus/ActionMenuItems";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { pinKey } from "../../hooks/useSidebarPins";
import type { SidebarPins } from "../../hooks/useSidebarPins";
import { useSidebarHoverCard } from "../../hooks/useSidebarThreadHoverCard";
import { SidebarProjectPreview } from "./SidebarProjectPreview";
import "./sidebar-project-info.css";

type ProjectInfoRowProps = {
  active: boolean;
  visible: boolean;
  name: string;
  path: string;
  sourceDirectories?: string[] | undefined;
  pins: SidebarPins;
  chatCount: number | undefined;
  children: ReactNode;
  newChat: ReactNode;
  onEditProject?: ((remove?: boolean | "rename") => void) | undefined;
  onArchived: () => void;
  editLocked?: boolean;
};

type ProjectInfoOpenMethod = "keyboard" | "pointer";

function positionProjectInfo(panel: HTMLElement, row: HTMLElement, gap = 4) {
  const viewport = window.visualViewport;
  const viewportWidth =
    viewport?.width ?? (document.documentElement.clientWidth || window.innerWidth);
  const viewportHeight =
    viewport?.height ?? (document.documentElement.clientHeight || window.innerHeight);
  const inset = 8;
  const left = (viewport?.offsetLeft ?? 0) + inset;
  const top = (viewport?.offsetTop ?? 0) + inset;
  const right = left + Math.max(0, viewportWidth - inset * 2);
  const bottom = top + Math.max(0, viewportHeight - inset * 2);

  panel.style.maxWidth = `${right - left}px`;
  panel.style.maxHeight = `${bottom - top}px`;
  const { width, height } = panel.getBoundingClientRect();
  const anchor = row.getBoundingClientRect();
  const rightOfRow = Math.max(left, anchor.right + gap);
  const leftOfRow = Math.min(right, anchor.left - gap) - width;
  let preferredLeft: number;
  let preferredTop = anchor.top;

  if (rightOfRow + width <= right) {
    preferredLeft = rightOfRow;
  } else if (leftOfRow >= left) {
    preferredLeft = leftOfRow;
  } else {
    const below = anchor.bottom + gap;
    const above = anchor.top - gap;
    const roomBelow = bottom - below;
    const roomAbove = above - top;
    preferredTop = height <= roomBelow || roomBelow >= roomAbove ? below : above - height;
    preferredLeft = getComputedStyle(row).direction === "rtl" ? anchor.right - width : anchor.left;
  }

  panel.style.left = `${Math.max(left, Math.min(preferredLeft, right - width))}px`;
  panel.style.top = `${Math.max(top, Math.min(preferredTop, bottom - height))}px`;
}

export function SidebarProjectInfoRow({
  active,
  visible,
  name,
  path,
  sourceDirectories,
  pins,
  chatCount,
  children,
  newChat,
  onEditProject,
  onArchived,
  editLocked,
}: ProjectInfoRowProps) {
  const id = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const [openMethod, setOpenMethod] = useState<ProjectInfoOpenMethod | null>(null);
  const point = useRef<{ x: number; y: number } | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const open = openMethod !== null;
  const hover = useSidebarHoverCard(
    rowRef,
    path,
    undefined,
    visible && !open,
    ".sidebar-project-button",
  );
  if (open && !visible) setOpenMethod(null);
  const { onPointerEnter: startPreview, ...previewEvents } = hover.rowEvents;

  const dismiss = useCallback((restoreFocus: boolean) => {
    if (restoreFocus) {
      const opener = openerRef.current;
      const target = opener?.isConnected && !opener.disabled ? opener : triggerRef.current;
      target?.focus({ preventScroll: true });
    }
    setOpenMethod(null);
  }, []);

  function openFrom(target: EventTarget | null, method: ProjectInfoOpenMethod) {
    if (!visible) return;
    setOpenMethod(method);
    if (open) {
      panelRef.current?.focus({ preventScroll: true });
      return;
    }
    openerRef.current =
      (target instanceof Element ? target.closest<HTMLButtonElement>("button:enabled") : null) ??
      triggerRef.current;
  }

  useLayoutEffect(() => {
    const row = rowRef.current;
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!open || !row || !trigger || !panel) return;

    // Manual mode uses the native top layer but keeps dismissal and focus behavior
    // consistent with the fixed-position fallback.
    const native = typeof panel.showPopover === "function";
    if (native) panel.showPopover();
    const position = () => {
      positionProjectInfo(panel, row);
      if (point.current) {
        panel.style.left =
          Math.max(8, Math.min(point.current.x, innerWidth - panel.offsetWidth - 8)) + "px";
        panel.style.top =
          Math.max(8, Math.min(point.current.y, innerHeight - panel.offsetHeight - 8)) + "px";
      }
    };
    position();
    panel.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });

    function handleOutsideInteraction(event: MouseEvent) {
      if (!(event.target instanceof Node) || panel!.contains(event.target)) return;
      const owner = event.type === "contextmenu" ? row! : trigger!;
      if (owner.contains(event.target)) return;
      // Don't steal focus from an outside control the user just selected.
      const focused = document.activeElement;
      dismiss(panel!.contains(focused) || focused === document.body);
    }

    function handleFocusIn(event: FocusEvent) {
      if (
        event.target instanceof Node &&
        !panel!.contains(event.target) &&
        !row!.contains(event.target)
      ) {
        dismiss(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss(true);
    }

    const viewport = window.visualViewport;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(position) : null;
    observer?.observe(panel);
    observer?.observe(row);
    document.addEventListener("click", handleOutsideInteraction, true);
    document.addEventListener("contextmenu", handleOutsideInteraction, true);
    document.addEventListener("focusin", handleFocusIn);
    document.addEventListener("keydown", handleEscape, true);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    viewport?.addEventListener("resize", position);
    return () => {
      observer?.disconnect();
      document.removeEventListener("click", handleOutsideInteraction, true);
      document.removeEventListener("contextmenu", handleOutsideInteraction, true);
      document.removeEventListener("focusin", handleFocusIn);
      document.removeEventListener("keydown", handleEscape, true);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
      viewport?.removeEventListener("resize", position);
      if (native && panel.isConnected && panel.matches(":popover-open")) panel.hidePopover();
    };
  }, [open, dismiss]);

  const pin = { path, title: name, threadId: null };
  const pinned = pins.keys.has(pinKey(pin));
  const blocked = editLocked ? "工作区暂时忙碌。" : !onEditProject ? "该项目不可编辑。" : undefined;
  const items: MenuAction[] = [
    {
      action: "pin",
      label: pinned ? "取消置顶" : "置顶",
      glyph: pinned ? "unpin" : "pin",
      shortcut: "P",
      run: () => pins.toggle(pin),
    },
    {
      action: "rename",
      label: "重命名项目",
      shortcut: "R",
      glyph: "rename",
      blocked,
      run: () => onEditProject?.("rename"),
    },
    { action: "edit", label: "编辑", shortcut: "E", blocked, run: () => onEditProject?.() },
    {
      action: "archive",
      label: "归档聊天",
      shortcut: "A",
      separator: true,
      blocked,
      run: () => {
        setArchiveError("");
        confirm.current?.showModal();
      },
    },
    {
      action: "remove",
      label: "移除项目",
      separator: true,
      blocked,
      run: () => onEditProject?.(true),
    },
  ];
  async function archive() {
    if (archiving || blocked) return;
    setArchiving(true);
    try {
      const rpc = await getDesktopRpc();
      const keep = pins.pins.flatMap((pin) =>
        pin.path === path && pin.threadId ? [pin.threadId] : [],
      );
      await rpc.request.archiveProjectChats(
        { workspacePath: path, keep },
        { maxRequestTime: 60000 },
      );
      onArchived();
      confirm.current?.close();
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : "无法归档项目聊天。");
    } finally {
      setArchiving(false);
    }
  }
  return (
    <>
      <div
        ref={rowRef}
        {...previewEvents}
        onPointerOver={(event) => {
          if ((event.target as HTMLElement).closest("[data-hover-tag]")) {
            if (!hover.visible) hover.dismiss();
          } else {
            startPreview(event);
          }
        }}
        data-project-preview-open={hover.visible || undefined}
        className="sidebar-project-row sidebar-project-info-row"
        data-active={active || undefined}
        data-project-info-open={open || undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          point.current = { x: event.clientX, y: event.clientY };
          openFrom(event.target, "pointer");
        }}
        onKeyDown={(event) => {
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          event.stopPropagation();
          point.current = null;
          openFrom(event.target, "keyboard");
        }}
      >
        {children}
        <button
          ref={triggerRef}
          type="button"
          className="sidebar-project-info-trigger"
          aria-label={`项目操作：${name}`}
          data-hover-tag="项目操作"
          data-hover-key="Shift+F10"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={id}
          onClick={(event) => {
            point.current = null;
            if (open) dismiss(true);
            else openFrom(event.currentTarget, event.detail === 0 ? "keyboard" : "pointer");
          }}
        >
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <circle cx="3.5" cy="8" r="1.15" />
            <circle cx="8" cy="8" r="1.15" />
            <circle cx="12.5" cy="8" r="1.15" />
          </svg>
        </button>
        {newChat}
      </div>
      {hover.visible && (
        <SidebarProjectPreview
          anchor={rowRef}
          card={hover.card}
          position={positionProjectInfo}
          name={name}
          path={path}
          sourceDirectories={sourceDirectories}
          chatCount={chatCount}
          pinned={pinned}
          onPin={() => pins.toggle(pin)}
          onEdit={
            blocked
              ? undefined
              : () => {
                  hover.dismiss();
                  onEditProject?.();
                }
          }
          onPointerLeave={hover.onCardLeave}
          onBlur={hover.onCardBlur}
        />
      )}
      <div
        ref={panelRef}
        id={id}
        className="sidebar-thread-menu sidebar-project-menu"
        data-keyboard-focus={openMethod === "keyboard" || undefined}
        popover="manual"
        hidden={!open}
        role="menu"
        aria-label={name + " 的项目操作"}
        aria-description={[path, chatCount !== undefined ? "已加载会话：" + chatCount : ""]
          .filter(Boolean)
          .join(" · ")}
        onKeyDown={(event) => menuKey(event, items)}
        tabIndex={-1}
      >
        {open && (
          <ActionMenuItems
            id={id}
            items={items}
            choose={(item) => {
              dismiss(true);
              item.run?.(() => {});
            }}
          />
        )}
      </div>
      <dialog
        ref={confirm}
        aria-busy={archiving}
        className="sidebar-thread-dialog"
        aria-labelledby={id + "-archive"}
        onClose={() => openerRef.current?.focus()}
        onCancel={(event) => {
          if (archiving) event.preventDefault();
        }}
      >
        <h3 id={id + "-archive"}>归档「{name}」的聊天？</h3>
        <p>将归档项目列表中的聊天，保留当前和置顶会话。可在设置中心的「已归档会话」中恢复。</p>
        {archiveError && (
          <Notification type="error" onClose={() => setArchiveError("")}>
            {archiveError}
          </Notification>
        )}
        <footer>
          <button type="button" disabled={archiving} onClick={() => confirm.current?.close()}>
            取消
          </button>
          <button
            type="button"
            className="confirm-primary"
            disabled={archiving}
            onClick={() => void archive()}
          >
            确认归档
          </button>
        </footer>
      </dialog>
    </>
  );
}
