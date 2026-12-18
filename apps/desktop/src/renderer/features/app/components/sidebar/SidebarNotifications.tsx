import { sidebarActivity as messages } from "../../locale";
import { locale } from "@codexbun/presentation/locale";
import {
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
  select: (path: string, id: string) => void;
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
const scope = (path: string) => (path.startsWith("local-chat:") ? "local-chat:" : path);
const routeKey = (path: string, id: string) => JSON.stringify([scope(path), id]);

export function useSidebarActivity(visible: boolean) {
  const notices = useSyncExternalStore(subscribeDesktopNotices, desktopNoticeSnapshot);
  useEffect(() => {
    if (visible) loadDesktopNotices();
  }, [visible]);
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState(savedRead);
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
      notices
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
          if (!open) loadDesktopNotices();
          setOpen(!open);
        }}
      >
        <svg
          width="18"
          height="18"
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
        {badges && unread.size > 0 && (
          <span className="sidebar-notifications-dot" aria-hidden="true" />
        )}
      </button>
    ),
    listProps: { id, notices, read, markRead, onKeyDown: escape },
  };
}

type Row = {
  path: string;
  id: string;
  title: string;
  at: number;
  notice?: string;
  running: boolean;
  unread: boolean;
};
function dayGroup(at: number, today: Date) {
  if (!at) return { id: "earlier", label: messages.earlier };
  const date = new Date(at);
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  const age = day(today) - day(date);
  if (age <= 0) return { id: "today", label: messages.today };
  if (age === 1) return { id: "yesterday", label: messages.yesterday };
  return age < 7
    ? {
        id: `weekday:${date.getDay()}`,
        label: date.toLocaleDateString(locale, { weekday: "long" }),
      }
    : { id: `date:${day(date)}`, label: date.toLocaleDateString(locale) };
}

export function SidebarActivityList({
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
  id: string;
  notices: DesktopNotice[];
  read: Set<string>;
  onKeyDown: (event: KeyboardEvent) => void;
  markRead: (path: string, id: string) => void;
}) {
  const directory = useChatDirectory(true, false);
  const running = useRunningThreads();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const groups = useMemo(() => {
    const rows = new Map<string, Row>();
    const add = (path: string, chat: { id: string; title: string; updatedAt?: number }) => {
      const key = routeKey(path, chat.id);
      rows.set(key, {
        path: scope(path),
        id: chat.id,
        title: chat.title.trim() || messages.untitled,
        at: chat.updatedAt ? chat.updatedAt * 1000 : (rows.get(key)?.at ?? 0),
        running: false,
        unread: false,
      });
    };
    for (const chat of directory) add(chat.workspacePath, chat);
    if (workspace) for (const chat of navigation?.threads ?? []) add(workspace.path, chat);
    for (const notice of notices) {
      const key = routeKey(notice.workspacePath, notice.threadId);
      const row: Row = rows.get(key) ?? {
        path: scope(notice.workspacePath),
        id: notice.threadId,
        title: notice.title,
        at: 0,
        running: false,
        unread: false,
      };
      if (!row.notice) row.notice = notice.title;
      row.at = Math.max(row.at, notice.createdAt);
      row.unread ||= !read.has(notice.id);
      rows.set(key, row);
    }
    for (const live of running) {
      const key = routeKey(live.workspacePath, live.threadId);
      const row = rows.get(key);
      if (row) row.running = true;
      else
        rows.set(key, {
          path: scope(live.workspacePath),
          id: live.threadId,
          title: messages.runningThread,
          at: 0,
          running: true,
          unread: false,
        });
    }
    const priority = { id: "priority", label: messages.priority };
    const buckets = new Map<string, { label: string; rows: Row[] }>([
      [priority.id, { label: priority.label, rows: [] }],
    ]);
    const now = new Date();
    for (const row of [...rows.values()].sort((a, b) => b.at - a.at)) {
      if (unreadOnly && !row.unread) continue;
      const group = row.unread || row.running ? priority : dayGroup(row.at, now);
      const bucket = buckets.get(group.id);
      if (bucket) bucket.rows.push(row);
      else buckets.set(group.id, { label: group.label, rows: [row] });
    }
    return buckets;
  }, [workspace, navigation, directory, notices, read, unreadOnly, running]);
  return (
    <nav
      onKeyDown={onKeyDown}
      id={id}
      className="sidebar-activity"
      aria-label={messages.conversationActivity}
    >
      {[...groups].map(([groupId, { label, rows }]) => (
        <section key={groupId} aria-label={label}>
          <div className="sidebar-activity-heading">
            <h2>{label}</h2>
            {groupId === "priority" && (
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
            )}
          </div>
          {!rows.length && <p className="sidebar-notice">{messages.noUnread}</p>}
          {rows.map((row) => (
            <ActivityRow
              key={routeKey(row.path, row.id)}
              row={row}
              selected={
                row.path === scope(workspace?.path ?? "") && navigation?.activeThreadId === row.id
              }
              disabled={locked || (projectLocked && row.path !== scope(workspace?.path ?? ""))}
              onSelect={() => {
                markRead(row.path, row.id);
                select(row.path, row.id);
              }}
            />
          ))}
        </section>
      ))}
    </nav>
  );
}

function ActivityRow({
  row,
  selected,
  disabled,
  onSelect,
}: {
  row: Row;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="sidebar-activity-row"
      disabled={disabled}
      onClick={onSelect}
      aria-current={selected || undefined}
      title={row.notice && row.notice !== row.title ? row.title + " · " + row.notice : row.title}
    >
      <span className="sidebar-label" dir="auto">
        {row.title}
      </span>
      {row.running ? (
        <span className="sidebar-activity-running" role="img" aria-label={messages.running} />
      ) : (
        row.unread && (
          <span className="sidebar-activity-unread" role="img" aria-label={messages.unread} />
        )
      )}
    </button>
  );
}
