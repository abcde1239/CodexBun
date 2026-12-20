import { useMemo, useRef, type ReactNode } from "react";
import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import type { ComposerSlashAction } from "@renderer/features/composer/hooks/useComposerSuggestions";
import {
  SidebarThreadActions,
  type ThreadMenuCommand,
  type ThreadMenuCommandHandle,
} from "@renderer/features/app/components/menus/SidebarThreadActions";
import { pinKey, useSidebarPins } from "@renderer/features/app/hooks/useSidebarPins";
import { threadActions, threadPinMenu } from "@renderer/features/app/locale";
import "./HeaderThreadActions.css";

export type HeaderThreadActionsProps = Pick<
  WindowWorkspace,
  "workspace" | "navigation" | "busy" | "projectNavigationLock" | "refresh"
> & {
  commandsBlocked?: boolean;
  render?: (header: ReactNode, commands: readonly ComposerSlashAction[]) => ReactNode;
};

export function HeaderThreadActions({
  workspace,
  navigation,
  busy,
  projectNavigationLock,
  refresh,
  commandsBlocked = false,
  render,
}: HeaderThreadActionsProps) {
  const pins = useSidebarPins();
  const handle = useRef<ThreadMenuCommandHandle>(null);
  const header = useRef<HTMLUListElement>(null);
  const thread = navigation?.threads.find(({ id }) => id === navigation.activeThreadId);
  const path = workspace?.path;
  const threadId = thread?.id;
  // Keep the request identity distinct even if the user leaves and returns to this thread.
  const scope = useMemo(
    () => (path && threadId ? { path, threadId } : undefined),
    [path, threadId],
  );
  if (!scope || !thread || workspace?.kind === "projectless") return render?.(null, []) ?? null;
  const title = thread.title.trim() || "未命名会话";
  const pinned = pins.keys.has(pinKey(scope));
  const view = (
    <ul ref={header} role="presentation" className="header-thread-actions">
      <SidebarThreadActions
        key={pinKey(scope)}
        header
        workspacePath={scope.path}
        threadId={scope.threadId}
        title={title}
        archiveBlocked={pinned ? "请先取消置顶，再归档此会话。" : undefined}
        commandBridge={render ? { scope, handle, blocked: commandsBlocked } : undefined}
        canEdit
        pin={{ ...scope, title }}
        pins={pins}
        locked={busy || Boolean(projectNavigationLock)}
        onChanged={() => void refresh()}
      >
        {null}
      </SidebarThreadActions>
    </ul>
  );
  if (!render) return view;
  function command(id: ThreadMenuCommand, title: string): ComposerSlashAction {
    return {
      id,
      command: id,
      title,
      executeOnSubmit: true,
      standalone: true,
      onSelect: () => {
        if (!scope || !header.current || header.current.closest("[hidden], [inert]")) return false;
        const opener = document.activeElement;
        return (
          handle.current?.run(scope, id, () => {
            if (
              opener instanceof HTMLElement &&
              opener.isConnected &&
              !opener.closest("[hidden], [inert]")
            )
              opener.focus({ preventScroll: true });
          }) ?? false
        );
      },
    };
  }
  const commands = [
    command("rename", threadActions.headings.rename),
    command("pin", pinned ? threadPinMenu.unpin : threadPinMenu.pinThread),
  ];
  if (!pinned) commands.push(command("archive", threadActions.headings.archive));
  return render(view, commands);
}
