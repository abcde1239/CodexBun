import { navigationMessages as navLabels } from "@renderer/features/app/navigationLocale";
import { useId, useRef, useState, useEffect, type ReactNode } from "react";
import type { Workspace, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import type { ChatBodyHit } from "@shared/conversation/chatBodySearch.ts";
import { SidebarSearch } from "./SidebarSearch";

type Props = {
  desktop: boolean;
  activityButton?: ReactNode;
  workspace: Workspace | null | undefined;
  projects: Workspace[];
  navigation: WorkspaceThreads | null;
  locked: boolean;
  searchVisible?: boolean;
  onBodyHit?: (hit: ChatBodyHit) => Promise<boolean>;
  threadLocked?: boolean;
  projectLocked?: boolean;
  onOpenProject: (path: string, threadId?: string) => void;
  onActivate: (id: string) => void;
};

// CodexMonitor dd61b9a: search is independent of project actions. A single-view
// client does not expose the official desktop product switcher.
export function SidebarHeader({
  desktop,
  activityButton,
  workspace,
  projects,
  navigation,
  locked,
  searchVisible = true,
  onBodyHit,
  threadLocked = locked,
  projectLocked = false,
  onOpenProject,
  onActivate,
}: Props) {
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    if (!searchVisible) {
      setOpen(false);
      return;
    }
    panel.current?.querySelector("input")?.focus();
    function dismiss(event: Event) {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !search.current?.contains(event.target)
      )
        setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      setOpen(false);
      search.current?.focus();
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open, searchVisible]);
  function select(action: () => void) {
    setOpen(false);
    search.current?.focus();
    action();
  }
  return (
    <header className="sidebar-header">
      <strong className="sidebar-brand">
        {!desktop && <img src="./app.ico" width={20} height={20} alt="" />}
        CodexBun
      </strong>
      {desktop && (
        <div className="sidebar-header-actions">
          {activityButton}
          <button
            ref={search}
            className="sidebar-search-toggle"
            type="button"
            aria-label={navLabels.search}
            data-hover-tag={navLabels.search}
            aria-expanded={open}
            aria-controls={open ? `${id}-search` : undefined}
            onClick={() => setOpen(!open)}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 5 5" />
            </svg>
          </button>
        </div>
      )}
      {desktop && open && searchVisible && (
        <div ref={panel} id={`${id}-search`} className="sidebar-header-panel sidebar-search-panel">
          <SidebarSearch
            projects={projects}
            workspace={workspace}
            navigation={navigation}
            threadLocked={threadLocked}
            projectLocked={projectLocked}
            bodyLocked={locked}
            onBodyHit={
              onBodyHit &&
              (async (hit) => {
                const opened = await onBodyHit(hit);
                if (opened) setOpen(false);
                return opened;
              })
            }
            onProject={(path) => select(() => onOpenProject(path))}
            onThread={(path, thread) =>
              select(() => {
                if (path === workspace?.path) onActivate(thread);
                else onOpenProject(path, thread);
              })
            }
          />
        </div>
      )}
    </header>
  );
}
