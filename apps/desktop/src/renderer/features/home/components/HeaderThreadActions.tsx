import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import { SidebarThreadActions } from "@renderer/features/app/components/menus/SidebarThreadActions";
import { pinKey, useSidebarPins } from "@renderer/features/app/hooks/useSidebarPins";
import "./HeaderThreadActions.css";

export type HeaderThreadActionsProps = Pick<
  WindowWorkspace,
  "workspace" | "navigation" | "busy" | "projectNavigationLock" | "refresh"
>;

export function HeaderThreadActions({
  workspace,
  navigation,
  busy,
  projectNavigationLock,
  refresh,
}: HeaderThreadActionsProps) {
  const pins = useSidebarPins();
  const thread = navigation?.threads.find(({ id }) => id === navigation.activeThreadId);
  if (!workspace || workspace.kind === "projectless" || !thread) return null;
  const title = thread.title.trim() || "未命名会话";
  return (
    <ul role="presentation" className="header-thread-actions">
      <SidebarThreadActions
        key={JSON.stringify([workspace.path, thread.id])}
        header
        workspacePath={workspace.path}
        threadId={thread.id}
        title={title}
        archiveBlocked={
          pins.keys.has(pinKey({ path: workspace.path, threadId: thread.id }))
            ? "请先取消置顶，再归档此会话。"
            : undefined
        }
        canEdit
        pin={{ path: workspace.path, threadId: thread.id, title }}
        pins={pins}
        locked={busy || Boolean(projectNavigationLock)}
        onChanged={() => void refresh()}
      >
        {null}
      </SidebarThreadActions>
    </ul>
  );
}
