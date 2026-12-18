import { useId, useRef } from "react";
import type { Workspace, WorkspaceThreads } from "@shared/workspace/workspace";
import { SidebarProjectInfoRow } from "./SidebarProjectInfoRow";
import { SidebarThreadActions } from "../menus/SidebarThreadActions";

import { pinKey, type SidebarPins } from "../../hooks/useSidebarPins";

import { SidebarPinButton } from "./SidebarPinButton";

// CodexMonitor dd61b9a: Sidebar -> PinnedThreadList -> ThreadRow. Desktop also pins folders.
export function SidebarPinned({
  pins,
  projects,
  workspace,
  navigation,
  locked,
  threadLocked = locked,
  projectLocked = false,
  onOpenProject,
  onEditProject,
  onRefresh,
  fallbackFocus,
}: {
  pins: SidebarPins;
  projects: Workspace[];
  workspace: Workspace | null | undefined;
  navigation: WorkspaceThreads | null;
  locked: boolean;
  threadLocked?: boolean;
  projectLocked?: boolean;
  onOpenProject: (path: string, threadId: string | null) => void;
  onEditProject?: ((project: Workspace, remove?: boolean | "rename") => void) | undefined;
  onRefresh?: () => void;
  fallbackFocus: () => void;
}) {
  const heading = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const byPath = new Map(projects.map((project) => [project.path, project]));
  const visible = pins.pins.filter((pin) => byPath.has(pin.path));
  if (!visible.length) return null;
  return (
    <section aria-labelledby={heading}>
      <h2 ref={titleRef} id={heading} tabIndex={-1} className="sidebar-title">
        置顶
      </h2>
      <ul className="sidebar-thread-list sidebar-pinned-list" role="list">
        {visible.map((pin) => {
          const project = byPath.get(pin.path)!;
          const current = pin.path === workspace?.path;
          const known =
            current && navigation && pin.threadId !== null
              ? navigation.threads.find((t) => t.id === pin.threadId)
              : undefined;
          const unavailable = current && navigation !== null && pin.threadId !== null && !known;
          const title = pin.threadId === null ? project.name : known?.title.trim() || pin.title;
          const updatedAt = known?.updatedAt;
          const bookmark = { ...pin, title };
          const beforeUnpin = () => {
            if (visible.length === 1) fallbackFocus();
            else titleRef.current?.focus();
          };
          const content = (
            <>
              <button
                type="button"
                className="sidebar-item-link"
                title={pin.threadId === null ? project.path : undefined}
                aria-description={unavailable ? "此项目中已找不到该会话" : project.name}
                aria-current={
                  current && navigation?.activeThreadId === pin.threadId ? "true" : undefined
                }
                disabled={
                  threadLocked ||
                  (!current && projectLocked) ||
                  unavailable ||
                  (current && !navigation)
                }
                onClick={() => onOpenProject(pin.path, pin.threadId)}
              >
                <svg
                  aria-hidden="true"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                >
                  <path d={pin.threadId === null ? "M3 7V5h6l3 3h9v11H3Z" : "M4 4h16v12H9l-5 4Z"} />
                </svg>
                <span className="sidebar-label" dir="auto">
                  {title}
                </span>
              </button>
              {pin.threadId === null && (
                <SidebarPinButton pin={bookmark} pins={pins} onBeforeToggle={beforeUnpin} />
              )}
            </>
          );
          const refresh = () => {
            onRefresh?.();
            window.dispatchEvent(
              new CustomEvent("codexbun-project-chats-changed", { detail: pin.path }),
            );
          };
          return pin.threadId === null ? (
            <li className="sidebar-item-row" key={pinKey(pin)}>
              <SidebarProjectInfoRow
                active={current}
                visible
                name={title}
                path={pin.path}
                pins={pins}
                chatCount={undefined}
                onEditProject={onEditProject && ((remove) => onEditProject(project, remove))}
                editLocked={locked || projectLocked}
                onArchived={refresh}
                newChat={null}
              >
                {content}
              </SidebarProjectInfoRow>
            </li>
          ) : (
            <SidebarThreadActions
              key={pinKey(pin)}
              title={title}
              workspacePath={pin.path}
              threadId={pin.threadId}
              {...(updatedAt === undefined ? {} : { updatedAt })}
              canEdit={!unavailable}
              pin={bookmark}
              pins={pins}
              locked={locked || unavailable || (current ? !navigation : projectLocked)}
              archiveBlocked="请先取消置顶，再归档此会话。"
              onBeforeUnpin={beforeUnpin}
              onChanged={refresh}
            >
              {content}
            </SidebarThreadActions>
          );
        })}
      </ul>
    </section>
  );
}
