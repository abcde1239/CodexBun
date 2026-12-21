import type { TrayItem } from "../../platform/windows/trayPopup.ts";
import type { DesktopChatRoute, DesktopTrayPreferences } from "@shared/app/notifications.ts";
import type { ChatDirectoryEntry } from "@shared/workspace/workspace.ts";

const routeKey = (workspacePath: string, threadId: string) =>
  JSON.stringify([
    workspacePath.startsWith("local-chat:") ? "local-chat:" : workspacePath,
    threadId,
  ]);

export function workspaceTrayMenu(
  rows: ChatDirectoryEntry[],
  active: DesktopChatRoute[],
  preferences: DesktopTrayPreferences,
) {
  const menu: TrayItem[] = [];
  const routes = new Map<string, DesktopChatRoute>();
  const running = new Set(active.map((route) => routeKey(route.workspacePath, route.threadId)));
  const unread = new Set(preferences.unread);
  const pinned = new Set(preferences.pinned);
  const sections = [
    { label: "运行中", matches: (key: string) => running.has(key) },
    { label: "未读", matches: (key: string) => unread.has(key) },
    { label: "置顶", matches: (key: string) => pinned.has(key) },
    { label: "最近会话", matches: () => true },
  ];
  for (const section of sections) {
    const entries: TrayItem[] = [];
    for (const row of rows) {
      const key = routeKey(row.workspacePath, row.id);
      if (!section.matches(key) || routes.has("chat:" + key)) continue;
      const action = "chat:" + key;
      const title = [row.title.trim() || "未命名会话", row.projectName || "本地聊天"].join(" · ");
      const label = title
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .slice(0, 130)
        .replaceAll("&", "&&");
      entries.push({ type: "normal", label, action });
      routes.set(action, {
        workspacePath: row.workspacePath,
        threadId: row.id,
        local: row.workspacePath.startsWith("local-chat:"),
      });
      if (entries.length >= 24) break;
    }
    if (entries.length) {
      const submenu = entries.slice(0, 6);
      if (entries.length > 6)
        submenu.push({ type: "normal", label: "更多", submenu: entries.slice(6) });
      menu.push({ type: "normal", label: section.label, submenu });
    }
  }
  if (menu.length) menu.push({ type: "separator" });
  menu.push(
    { type: "normal", label: "新建聊天", action: "new-chat" },
    { type: "normal", label: "打开 CodexBun", action: "open" },
    { type: "separator" },
    { type: "normal", label: "退出 CodexBun", action: "quit" },
  );
  return { menu, routes };
}
