import { useEffect, useEffectEvent, useRef } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import type {
  DesktopActivation,
  DesktopChatRoute,
  DesktopTrayPreferences,
} from "@shared/app/notifications";
import { subscribeSidebarPins, trayPinnedThreads } from "./useSidebarPins";
import { subscribeTrayUnread, trayUnreadThreads } from "./threadUnread";

export function useDesktopNoticeActivation(
  state: Pick<
    WindowWorkspace,
    | "desktop"
    | "loading"
    | "projectsLoaded"
    | "busy"
    | "projectNavigationLock"
    | "workspace"
    | "navigation"
    | "openLocalThread"
    | "onOpenProject"
  >,
  commands?: {
    newChat: () => void | Promise<void>;
    petSettings: () => void;
    ready: () => boolean;
    openThread?: (route: DesktopChatRoute) => Promise<void>;
  },
) {
  const queued = useRef<DesktopActivation | null>(null);
  const ready = useEffectEvent(
    () =>
      state.desktop &&
      !state.loading &&
      state.projectsLoaded &&
      !state.busy &&
      !state.projectNavigationLock &&
      (!state.workspace || !!state.navigation),
  );
  const navigate = useEffectEvent(async () => {
    if (!queued.current || !ready()) return;
    const notice = queued.current;
    if ("command" in notice) {
      if (!commands?.ready()) return;
      queued.current = null;
      return notice.command === "new-chat" ? commands.newChat() : commands.petSettings();
    }
    queued.current = null;
    // Existing navigation validates the registered project and current thread catalog.
    // A rejected route leaves its normal visible error and the durable inbox entry.
    if (commands?.openThread) return commands.openThread(notice);
    if (notice.local) return state.openLocalThread?.(notice.threadId);
    state.onOpenProject(notice.workspacePath, notice.threadId);
  });
  useEffect(() => {
    if (!state.desktop) return;
    let disposed = false,
      pending = false;
    let preferences: DesktopTrayPreferences | undefined;
    function refreshTray() {
      preferences = { pinned: trayPinnedThreads(), unread: trayUnreadThreads() };
    }
    refreshTray();
    const dropPins = subscribeSidebarPins(refreshTray);
    const dropUnread = subscribeTrayUnread(refreshTray);
    window.addEventListener("storage", refreshTray);
    const poll = async () => {
      if (pending || disposed || !ready()) return;
      pending = true;
      try {
        if (!queued.current) {
          const offered = preferences;
          queued.current = await (
            await getDesktopRpc()
          ).request.takeDesktopNoticeActivation(offered);
          if (preferences === offered) preferences = undefined;
        }
        if (!disposed) await navigate();
      } catch {
        /* Reconnect on the next poll; preserve a received activation. */
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener("storage", refreshTray);
      dropPins();
      dropUnread();
    };
  }, [state.desktop]);
}
