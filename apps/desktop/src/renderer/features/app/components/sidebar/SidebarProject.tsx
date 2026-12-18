import { useWindowCommandHint } from "../../utils/windowShortcutHints";
import { useId, useState } from "react";
import type { Workspace, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { SidebarProjectInfoRow } from "./SidebarProjectInfoRow";
import type { SidebarThreadPreview } from "@renderer/features/workspaces/hooks/useWorkspaceThreads";
import { SidebarThreads } from "./SidebarThreads";
import { useExpandedProjectThreads } from "@renderer/features/workspaces/hooks/useExpandedProjectThreads";
import { pinKey, type SidebarPins } from "../../hooks/useSidebarPins";

type ProjectProps = {
  pins: SidebarPins;
  project: Workspace;
  active: boolean;
  preload?: boolean;
  visible: boolean;
  paneHidden?: boolean;
  locked: boolean;
  threadLocked: boolean;
  projectLocked: boolean;
  navigation: WorkspaceThreads | null;
  threadPreview?: SidebarThreadPreview | null;
  navigationError: string;
  onActivate: (id: string) => void;
  onNewChat: () => void;
  onRefresh: () => void;
  onOpenProject: (path: string, threadId?: string | null) => void;
  onEditProject?: ((remove?: boolean | "rename") => void) | undefined;
};

export function SidebarProject({
  project,
  pins,
  active,
  preload,
  visible,
  paneHidden,
  locked,
  threadLocked,
  projectLocked,
  navigation,
  threadPreview,
  navigationError,
  onActivate,
  onNewChat,
  onRefresh,
  onOpenProject,
  onEditProject,
}: ProjectProps) {
  const id = useId();
  const [expanded, setExpanded] = useState(active);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (active) setExpanded(true);
  }
  const newChatHint = useWindowCommandHint("newChat");
  const inactive = useExpandedProjectThreads(
    project.path,
    visible && (expanded || (preload ? "preload" : false)),
    active,
    active && !navigationError ? navigation : null,
  );
  return (
    <section className="sidebar-group" aria-label={project.name}>
      <SidebarProjectInfoRow
        active={active}
        visible={visible && !paneHidden}
        name={project.name}
        path={project.path}
        sourceDirectories={project.sourceDirectories}
        pins={pins}
        onEditProject={onEditProject}
        onArchived={() => {
          if (active) onRefresh();
          else void inactive.refresh();
        }}
        editLocked={locked || projectLocked}
        chatCount={
          active
            ? navigationError
              ? undefined
              : navigation?.threads.length
            : inactive.error
              ? undefined
              : inactive.catalog?.threads.length
        }
        newChat={
          <button
            className="sidebar-new-thread"
            type="button"
            aria-label="新建会话"
            data-hover-tag="新建会话"
            {...newChatHint}
            onClick={() => (active ? onNewChat() : onOpenProject(project.path, null))}
            disabled={locked || (active ? !navigation || Boolean(navigationError) : projectLocked)}
          >
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M14 6l4 4m-9 5 1-4 8-8 3 3-8 8-4 1Z" />
            </svg>
          </button>
        }
      >
        <div className="sidebar-workspace-title">
          <button
            type="button"
            className="sidebar-toggle"
            aria-label={`${project.name} 的会话`}
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded((value) => !value)}
          >
            <svg
              className="sidebar-folder"
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
            >
              <path
                d={
                  expanded
                    ? "M3 17V6a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v2M3 18l2-7h16l-2 8H4Z"
                    : "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
                }
              />
            </svg>
          </button>
          <button
            type="button"
            className="sidebar-project-button"
            aria-description={active ? "当前项目" : undefined}
            disabled={threadLocked || (!active && projectLocked)}
            aria-current={
              active &&
              navigation?.activeThreadId === null &&
              !pins.keys.has(pinKey({ path: project.path, threadId: null }))
                ? "page"
                : undefined
            }
            onClick={() => {
              setExpanded(true);
              onOpenProject(project.path, null);
            }}
          >
            <span className="sidebar-label" dir="auto">
              {project.name}
            </span>
          </button>
        </div>
      </SidebarProjectInfoRow>
      <div id={id} className="sidebar-threads" hidden={!expanded}>
        {visible &&
          expanded &&
          (active ? (
            <SidebarThreads
              pins={pins}
              path={project.path}
              catalog={navigation}
              preview={threadPreview ?? inactive.catalog?.threads}
              currentId={navigation?.activeThreadId ?? null}
              active
              locked={threadLocked}
              actionsLocked={locked || projectLocked}
              error={navigationError}
              onRetry={onRefresh}
              onSelect={onActivate}
            />
          ) : (
            <SidebarThreads
              catalog={inactive.catalog}
              error={inactive.error}
              onRetry={inactive.refresh}
              pins={pins}
              path={project.path}
              locked={threadLocked || projectLocked}
              actionsLocked={locked || projectLocked}
              onSelect={(id) => onOpenProject(project.path, id)}
            />
          ))}
      </div>
    </section>
  );
}
