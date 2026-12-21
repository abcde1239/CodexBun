import { showTrayPopup } from "../../platform/windows/trayPopup.ts";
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
  tray: Pick<Tray, "visible" | "on" | "remove">,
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
  let showing = false;
  let refresh: ReturnType<typeof setTimeout> | undefined;

  async function openMenu() {
    if (showing || isClosing() || !tray.visible) return;
    showing = true;
    try {
      const { menu, routes } = workspaceTrayMenu(
        rows,
        activeRoutes(),
        preferences ?? emptyPreferences,
      );
      const action = await showTrayPopup(menu);
      if (!action || isClosing() || !tray.visible) return;
      if (action === "open") restoreWindow();
      else if (action === "quit") quit();
      else if (action === "new-chat") activateDesktop({ command: action });
      else {
        const route = routes.get(action);
        if (route) activateDesktop(route);
      }
    } catch (error) {
      console.warn("Could not open the tray menu", error);
      if (!isClosing()) restoreWindow();
    } finally {
      showing = false;
    }
  }

  function scheduleRefresh() {
    if (!tray.visible || !preferences || isClosing() || refresh) return;
    refresh = setTimeout(async () => {
      refresh = undefined;
      try {
        rows = await readChats();
      } catch (error) {
        if (!isClosing()) console.warn("Could not refresh the tray conversations", error);
      }
    }, 300);
  }

  if (tray.visible) tray.on("tray-clicked", openMenu);

  return {
    visible: () => tray.visible,
    updatePreferences(value: DesktopTrayPreferences | undefined) {
      if (!tray.visible || !value) return;
      const first = !preferences;
      preferences = { pinned: preferenceKeys(value.pinned), unread: preferenceKeys(value.unread) };
      if (first) scheduleRefresh();
    },
    scheduleRefresh,
    cancelRefresh: () => clearTimeout(refresh),
    remove: () => tray.remove(),
  };
}
