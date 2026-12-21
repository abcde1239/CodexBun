import type { DesktopNotice } from "@shared/app/notifications";
import type { ChatDirectoryEntry, Workspace, WorkspaceThreads } from "@shared/workspace/workspace";
import type { SidebarPin } from "../../hooks/useSidebarPins";
import type { ActivityView } from "../../utils/liveActivity";
import { labels } from "./activityLabels";
import { navigationMessages } from "../../navigationLocale";
export const scope = (path: string) => (path.startsWith("local-chat:") ? "local-chat:" : path);
export const routeKey = (path: string, id: string) => JSON.stringify([scope(path), id]);

export type Row = {
  path: string;
  id: string;
  title: string;
  at: number;
  live?: ActivityView;
  running: boolean;
  unread: boolean;
};
export function activityGroups({
  workspace,
  navigation,
  directory,
  notices,
  read,
  running,
  unreadOnly,
  projects,
  pins,
  liveRows,
}: {
  workspace: Workspace | null | undefined;
  navigation: WorkspaceThreads | null;
  directory: ChatDirectoryEntry[];
  notices: DesktopNotice[];
  read: Set<string>;
  running: readonly { workspacePath: string; threadId: string }[];
  unreadOnly: boolean;
  projects: Workspace[];
  pins: SidebarPin[];
  liveRows: ActivityView[];
}) {
  const names = new Map(projects.map((p) => [p.path, p.name]));
  const titles = new Map(
    directory.map((chat) => [routeKey(chat.workspacePath, chat.id), chat.title]),
  );
  if (workspace)
    for (const chat of navigation?.threads ?? [])
      titles.set(routeKey(workspace.path, chat.id), chat.title);
  const archived = new Set(navigation?.archivedThreads?.map((thread) => thread.id));
  const rows = new Map<string, Row>();
  function get(path: string, id: string, at: number) {
    const key = routeKey(path, id);
    const row: Row = rows.get(key) ?? {
      path: scope(path),
      id,
      at,
      title: titles.get(key)?.trim() || "",
      running: false,
      unread: false,
    };
    row.at = Math.max(row.at, at);
    rows.set(key, row);
    return row;
  }
  for (const n of notices) {
    if (read.has(n.id)) continue;
    const row = get(n.workspacePath, n.threadId, n.createdAt);
    row.unread = true;
    row.title ||= n.title;
  }
  for (const item of running) get(item.workspacePath, item.threadId, 0).running = true;
  for (const live of liveRows) {
    const row = get(live.path, live.thread, live.at);
    row.live = live;
    row.running = live.status === "running";
  }
  const pinnedProjects = new Set<string>(),
    pinnedChats = new Set<string>();
  for (const pin of pins)
    if (pin.threadId === null) pinnedProjects.add(pin.path);
    else pinnedChats.add(routeKey(pin.path, pin.threadId));
  const sections = [
    { label: labels.pinned, items: new Map<string, Row[]>() },
    { label: navigationMessages.projects, items: new Map<string, Row[]>() },
    { label: labels.chats, items: new Map<string, Row[]>() },
  ];
  const rank = (row: Row) =>
    row.live?.status === "approval" || row.live?.status === "question" ? 0 : row.running ? 1 : 2;
  for (const row of [...rows.values()].sort((a, b) => rank(a) - rank(b) || b.at - a.at)) {
    if (workspace && row.path === scope(workspace.path) && archived.has(row.id)) continue;
    if (unreadOnly && !row.unread) continue;
    const single = pinnedChats.has(routeKey(row.path, row.id));
    const section =
      sections[single || pinnedProjects.has(row.path) ? 0 : row.path === "local-chat:" ? 2 : 1];
    const key = single || row.path === "local-chat:" ? "" : row.path;
    const bucket = section.items.get(key) ?? [];
    bucket.push(row);
    section.items.set(key, bucket);
  }
  return sections
    .filter((section) => section.items.size)
    .map((section) => ({
      ...section,
      items: [...section.items].map(([path, rows]) => ({
        path,
        rows,
        name: names.get(path) || path.split(/[\\/]/).pop() || path,
      })),
    }));
}
