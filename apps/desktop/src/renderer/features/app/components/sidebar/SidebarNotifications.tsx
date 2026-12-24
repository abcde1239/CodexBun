import { useNotification } from "../Notification";
import { sidebarActivity as messages } from "../../locale";
import { useLiveActivity } from "../../hooks/useLiveActivity";
import type { SidebarPin } from "../../hooks/useSidebarPins";
import type { ActivityView } from "../../utils/liveActivity";
import { labels } from "./activityLabels";
import { ProjectFolder } from "./ProjectFolder";
import { scope, routeKey, activityGroups, type Row } from "./activityGroups";
import {
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  type KeyboardEvent,
  useState,
  useSyncExternalStore,
} from "react";
import type { DesktopNotice } from "@shared/app/notifications";
import type { Workspace, WorkspaceThreads } from "@shared/workspace/workspace";
import { useSidebarUnreadBadgePreference } from "@renderer/features/settings/preferences/sidebarUnreadBadgePreference";
import { useChatDirectory } from "@renderer/features/threads/hooks/useChatDirectory";
import { useRunningThreads } from "@renderer/features/threads/hooks/useThreadRunning";
import {
  desktopNoticeSnapshot,
  loadDesktopNotices,
  subscribeDesktopNotices,
} from "@renderer/services/platform/desktopNotices";
import { useWindowCommandHint, WindowShortcutHints } from "../../utils/windowShortcutHints";
import "./sidebar-notifications.css";

type Routes = {
  workspace: Workspace | null | undefined;
  navigation: WorkspaceThreads | null;
  locked: boolean;
  projectLocked: boolean;
  projects: Workspace[];
  pins: SidebarPin[];
  select: (path: string, id: string, sideParent?: string) => Promise<boolean>;
};
const readKey = "codexBun.activity.readNotices";
function savedRead(): Set<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(readKey) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}
export function useSidebarActivity(
  visible: boolean,
  workspace: Routes["workspace"],
  navigation: Routes["navigation"],
) {
  const live = useLiveActivity(visible);
  const snapshot = useSyncExternalStore(subscribeDesktopNotices, desktopNoticeSnapshot);
  const { liveRows, notices: candidates } = useMemo(() => {
    if (!workspace || !navigation?.archivedThreads?.length)
      return { liveRows: live, notices: snapshot };
    const archived = new Set(
      navigation.archivedThreads.map((thread) => routeKey(workspace.path, thread.id)),
    );
    return {
      liveRows: live.filter((row) => !archived.has(routeKey(row.path, row.thread))),
      notices: snapshot.filter((n) => !archived.has(routeKey(n.workspacePath, n.threadId))),
    };
  }, [snapshot, live, workspace, navigation]);
  const pending = liveRows.some((row) => row.status === "approval" || row.status === "question");

  useEffect(() => {
    if (visible) loadDesktopNotices();
  }, [visible]);
  const [open, setOpen] = useState(false);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [read, setRead] = useState(savedRead);
  const running = useRunningThreads();
  const currentPath = scope(workspace?.path ?? "");
  const remoteNotice = candidates.find(
    (n) => !read.has(n.id) && (!navigation || scope(n.workspacePath) !== currentPath),
  );
  const directory = useChatDirectory(
    visible && (!!remoteNotice || (open && !!(liveRows.length || running.length))),
    false,
    `${catalogRevision}:${remoteNotice?.id ?? ""}`,
  );
  const directoryTitles = useMemo(
    () => new Map(directory.map((chat) => [routeKey(chat.workspacePath, chat.id), chat.title])),
    [directory],
  );
  // A notification describes a past event, not a navigable thread. Never use its
  // status as a conversation title or consume it just because a catalog is incomplete.
  const notices = useMemo(() => {
    const current = new Set(navigation?.threads.map((thread) => thread.id));
    const active = new Set(liveRows.map((row) => routeKey(row.path, row.thread)));
    for (const row of running) active.add(routeKey(row.workspacePath, row.threadId));
    return candidates.filter((n) => {
      const key = routeKey(n.workspacePath, n.threadId);
      if (active.has(key)) return true;
      return navigation && scope(n.workspacePath) === currentPath
        ? current.has(n.threadId)
        : directoryTitles.has(key);
    });
  }, [candidates, currentPath, navigation, directoryTitles, liveRows, running]);
  const id = useId();
  const shortcut = useContext(WindowShortcutHints);
  const fallback = useRef<HTMLButtonElement>(null);
  const trigger = shortcut?.activityButton ?? fallback;
  function escape(event: KeyboardEvent) {
    if (!open || event.key !== "Escape" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus();
  }
  const hint = useWindowCommandHint("openActivity");
  const { enabled: badges } = useSidebarUnreadBadgePreference();
  const unread = new Set(
    notices.filter((n) => !read.has(n.id)).map((n) => routeKey(n.workspacePath, n.threadId)),
  );
  useEffect(() => {
    function sync(e: StorageEvent) {
      if (e.key === readKey || e.key === null) setRead(savedRead());
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function markRead(path: string, threadId: string) {
    const key = routeKey(path, threadId);
    const persisted = savedRead();
    const next = new Set(
      snapshot
        .filter(
          (n) =>
            read.has(n.id) || persisted.has(n.id) || routeKey(n.workspacePath, n.threadId) === key,
        )
        .map((n) => n.id),
    );
    setRead(next);
    try {
      localStorage.setItem(readKey, JSON.stringify([...next]));
    } catch {
      /* Window-local reading remains available. */
    }
  }
  return {
    open,
    close: () => setOpen(false),
    button: (
      <button
        type="button"
        className="sidebar-notifications-trigger"
        ref={trigger}
        onKeyDown={escape}
        aria-label={
          badges && unread.size ? messages.unreadActivity(unread.size) : messages.activity
        }
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-hover-tag={messages.activity}
        {...hint}
        onClick={() => {
          if (!open) {
            loadDesktopNotices();
            setCatalogRevision((value) => value + 1);
          }
          setOpen(!open);
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 9a6 6 0 0 0-12 0c0 7-3 8-3 9h18c0-1-3-2-3-9ZM9.5 20a2.8 2.8 0 0 0 5 0" />
        </svg>
        {badges && (pending || unread.size > 0) && (
          <span className="sidebar-notifications-dot" aria-hidden="true" />
        )}
      </button>
    ),
    listProps: {
      running,
      directoryTitles,
      liveRows,
      id,
      notices,
      read,
      markRead,
      onKeyDown: escape,
    },
  };
}

export function SidebarActivityList({
  projects,
  pins,
  running,
  directoryTitles,
  liveRows,
  workspace,
  navigation,
  locked,
  projectLocked,
  select,
  id,
  notices,
  read,
  markRead,
  onKeyDown,
}: Routes & {
  running: ReturnType<typeof useRunningThreads>;
  directoryTitles: ReadonlyMap<string, string>;
  liveRows: ActivityView[];
  id: string;
  notices: DesktopNotice[];
  read: Set<string>;
  onKeyDown: (event: KeyboardEvent) => void;
  markRead: (path: string, id: string) => void;
}) {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [opening, setOpening] = useState<string>();
  const currentPath = scope(workspace?.path ?? "");
  const [notice, notify] = useNotification();
  const groups = useMemo(() => {
    return activityGroups({
      workspace,
      navigation,
      directoryTitles,
      notices,
      read,
      running,
      unreadOnly,
      projects,
      pins,
      liveRows,
    });
  }, [
    workspace,
    navigation,
    directoryTitles,
    notices,
    read,
    running,
    unreadOnly,
    projects,
    pins,
    liveRows,
  ]);
  async function visit(row: Row) {
    setOpening(routeKey(row.path, row.id));
    notify();
    try {
      if (await select(row.live?.path ?? row.path, row.id, row.live?.sideParent))
        markRead(row.path, row.id);
      else notify(labels.unavailable);
    } catch {
      notify(labels.unavailable);
    } finally {
      setOpening(undefined);
    }
  }
  return (
    <nav
      onKeyDown={onKeyDown}
      id={id}
      className="sidebar-activity"
      aria-label={messages.conversationActivity}
    >
      <div className="sidebar-project-heading sidebar-activity-heading">
        <h2 className="sidebar-title">{groups[0]?.label ?? messages.conversationActivity}</h2>
        <button
          type="button"
          aria-label={messages.onlyUnread}
          aria-pressed={unreadOnly}
          data-hover-tag={messages.onlyUnread}
          onClick={() => setUnreadOnly(!unreadOnly)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <path d="M2 6h8m5 0h3M2 14h3m5 0h8" />
            <circle cx="12.5" cy="6" r="2.5" />
            <circle cx="7.5" cy="14" r="2.5" />
          </svg>
        </button>
      </div>
      {!groups.length && (
        <p className="sidebar-notice">{unreadOnly ? messages.noUnread : labels.empty}</p>
      )}
      {notice}
      {groups.map((group, index) => (
        <section key={group.label} aria-label={group.label}>
          {index > 0 && <h2 className="sidebar-title">{group.label}</h2>}
          <div
            className={group.items.some((item) => item.path) ? "sidebar-workspace-list" : undefined}
          >
            {group.items.map(({ path, name, rows }) => (
              <ActivityProject key={path} path={path} name={name} rows={rows}>
                {(row) => {
                  const key = routeKey(row.path, row.id);
                  const status = row.live?.status;
                  const kind = row.live?.sideParent
                    ? labels.side
                    : row.live?.childOf
                      ? labels.child
                      : "";
                  const title = row.title || kind || messages.untitled;
                  const detail = [kind && row.title ? kind : "", status ? labels[status] : ""]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <button
                      key={key}
                      data-opening={opening === key || undefined}
                      type="button"
                      className="sidebar-item-link sidebar-activity-row"
                      disabled={
                        opening !== undefined ||
                        locked ||
                        (projectLocked && row.path !== currentPath)
                      }
                      aria-current={
                        (row.path === currentPath && navigation?.activeThreadId === row.id) ||
                        undefined
                      }
                      title={[title, detail].filter(Boolean).join(" · ")}
                      onClick={() => void visit(row)}
                    >
                      {!path && (
                        <svg
                          aria-hidden="true"
                          width="16"
                          height="16"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.7"
                        >
                          <path d="M4 17a9 9 0 1 1 4 3L3 21Z" />
                        </svg>
                      )}
                      <span className="sidebar-label" dir="auto">
                        {title}
                      </span>
                      {row.running ? (
                        <span
                          className="sidebar-activity-running"
                          role="img"
                          aria-label={messages.running}
                        />
                      ) : (
                        status && <span className="sidebar-activity-state">{labels[status]}</span>
                      )}
                      {row.unread && (
                        <span
                          className="sidebar-activity-unread"
                          role="img"
                          aria-label={messages.unread}
                        />
                      )}
                    </button>
                  );
                }}
              </ActivityProject>
            ))}
          </div>
        </section>
      ))}
    </nav>
  );
}
function ActivityProject({
  path,
  name,
  rows,
  children,
}: {
  path: string;
  name: string;
  rows: Row[];
  children: (row: Row) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  const [all, setAll] = useState(false);
  if (!path) return <>{rows.map(children)}</>;
  return (
    <div className="sidebar-activity-project">
      <button
        className="sidebar-activity-folder"
        type="button"
        title={path}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <ProjectFolder expanded={expanded} />
        <span className="sidebar-label" dir="auto">
          {name}
        </span>
      </button>
      {expanded && (all ? rows : rows.slice(0, 8)).map(children)}
      {expanded && rows.length > 8 && (
        <button
          type="button"
          className="sidebar-item-link sidebar-activity-row"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? labels.less : labels.more}
        </button>
      )}
    </div>
  );
}
