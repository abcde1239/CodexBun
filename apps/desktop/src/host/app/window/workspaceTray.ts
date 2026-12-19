import type { Tray } from "electrobun/main";
import type {
  DesktopActivation,
  DesktopChatRoute,
  DesktopTrayPreferences,
} from "@shared/app/notifications.ts";
import type { ChatDirectoryEntry } from "@shared/workspace/workspace.ts";
import { workspaceTrayMenu } from "./workspaceTrayMenu.ts";

const emptyPreferences: DesktopTrayPreferences = { pinned: [], unread: [] };

function preferenceKeys(values: unknown) {
  return Array.isArray(values)
    ? values
        .slice(0, 200)
        .filter((value): value is string => typeof value === "string" && value.length <= 2048)
    : [];
}

export function attachWorkspaceTray(
  tray: Pick<Tray, "visible" | "setMenu" | "on" | "remove">,
  {
    isClosing,
    activeRoutes,
    readChats,
    restoreWindow,
    activateDesktop,
    quit,
  }: {
    isClosing: () => boolean;
    activeRoutes: () => DesktopChatRoute[];
    readChats: () => Promise<ChatDirectoryEntry[]>;
    restoreWindow: () => void;
    activateDesktop: (action: DesktopActivation) => void;
    quit: () => void;
  },
) {
  let preferences: DesktopTrayPreferences | undefined;
  let rows: ChatDirectoryEntry[] = [];
  let routes = new Map<string, DesktopChatRoute>();
  let menuSignature = "";
  let refresh: ReturnType<typeof setTimeout> | undefined;

  function updateMenu() {
    if (!tray.visible || isClosing()) return;
    const next = workspaceTrayMenu(rows, activeRoutes(), preferences ?? emptyPreferences);
    const signature = JSON.stringify(next.menu);
    if (signature === menuSignature) return;
    try {
      tray.setMenu(next.menu);
      menuSignature = signature;
      routes = next.routes;
    } catch (error) {
      console.warn("Could not update the tray menu", error);
    }
  }

  function scheduleRefresh() {
    if (!tray.visible || !preferences || isClosing() || refresh) return;
    refresh = setTimeout(async () => {
      refresh = undefined;
      try {
        rows = await readChats();
        updateMenu();
      } catch (error) {
        if (!isClosing()) console.warn("Could not refresh the tray conversations", error);
      }
    }, 300);
  }

  if (tray.visible) {
    updateMenu();
    tray.on("tray-clicked", (event) => {
      const { action } = (event as { data: { action: string } }).data;
      if (action === "open") restoreWindow();
      else if (action === "quit") quit();
      else if (action === "new-chat") activateDesktop({ command: action });
      else {
        const route = routes.get(action);
        if (route) activateDesktop(route);
      }
    });
  }

  return {
    visible: () => tray.visible,
    updatePreferences(value: DesktopTrayPreferences | undefined) {
      if (!tray.visible || !value) return;
      const first = !preferences;
      preferences = { pinned: preferenceKeys(value.pinned), unread: preferenceKeys(value.unread) };
      if (first) scheduleRefresh();
      else updateMenu();
    },
    scheduleRefresh,
    cancelRefresh: () => clearTimeout(refresh),
    remove: () => tray.remove(),
  };
}
