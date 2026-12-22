import { Notification } from "@renderer/features/app/components/Notification";
import { navigationMessages as navLabels } from "@renderer/features/app/navigationLocale";
import { ChevronIcon } from "../ChevronIcon";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useWindowCommandHint } from "../../utils/windowShortcutHints";
import { useCompactSidebar } from "../../hooks/useCompactSidebar";
import { SidebarPinned } from "./SidebarPinned";
import { useSidebarPins } from "../../hooks/useSidebarPins";
import { SidebarActivityList, useSidebarActivity } from "./SidebarNotifications";
import { SidebarHeader } from "./SidebarHeader";
import { SettingsButton } from "@renderer/features/settings/components/controls/SettingsButton";
import { canStartNewChat, prepareNewChat } from "../../hooks/useWindowNavigation";
import { useEffectEvent, useId, useLayoutEffect, useRef, useState, type Ref } from "react";
import type { Workspace, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import type { ChatBodyHit } from "@shared/conversation/chatBodySearch.ts";
import { SidebarProject } from "./SidebarProject";
import type { SidebarThreadPreview } from "@renderer/features/workspaces/hooks/useWorkspaceThreads";
import { SidebarRetry } from "./SidebarThreads";
import { useProjectOrganization } from "@renderer/features/workspaces/hooks/useProjectOrganization";
import { groupProjects } from "@renderer/features/workspaces/state/projectOrganization";

type SidebarProps = {
  hidden?: boolean;
  searchVisible?: boolean;
  onActivity?: (path: string, thread: string, sideParent?: string) => Promise<boolean>;
  onBodyHit?: (hit: ChatBodyHit) => Promise<boolean>;
  rail?: boolean;
  panelRef?: Ref<HTMLElement>;
  workspace: Workspace | null | undefined;
  desktop: boolean;
  loading: boolean;
  projectsLoaded?: boolean;
  preloadNextProject?: boolean;
  navigation: WorkspaceThreads | null;
  threadPreview?: SidebarThreadPreview | null;
  localThreads?: SidebarThreadPreview;
  onOpenLocalThread?: (id: string) => Promise<boolean>;
  busy: boolean;
  threadSwitchPending?: boolean;
  projectSelectionPending?: boolean;
  projectLocked?: boolean;
  navigationError: string;
  projects: Workspace[];
  projectsError: string;
  onChoose: () => void;
  onChooseForNewChat: () => Promise<boolean>;
  onActivate: (id: string | null) => Promise<boolean>;
  onRevealMainChat: () => void;
  onOpenUsage?: () => void;
  updateButton?: React.ReactNode;
  onOpenSettings?: () => void;
  onRefresh: () => void;
  onProjectsRefresh: () => void;
  onOpenProject: (path: string, threadId?: string | null) => void;
  onEditProject?: ((project: Workspace, remove?: boolean | "rename") => void) | undefined;
};

export function Sidebar({
  rail = false,
  panelRef,
  hidden = false,
  searchVisible = true,
  onActivity,
  onBodyHit,
  workspace,
  desktop,
  loading,
  projectsLoaded = true,
  preloadNextProject = false,
  navigation,
  threadPreview,
  localThreads = [],
  onOpenLocalThread,
  busy,
  threadSwitchPending = false,
  projectSelectionPending = false,
  projectLocked = false,
  navigationError,
  projects,
  projectsError,
  onChoose,
  onChooseForNewChat,
  onActivate,
  onRevealMainChat,
  onOpenSettings,
  updateButton,
  onOpenUsage,
  onRefresh,
  onProjectsRefresh,
  onOpenProject,
  onEditProject,
}: SidebarProps) {
  const newChatHint = useWindowCommandHint("newChat");
  const folderHint = useWindowCommandHint("openFolder");
  const compact = useCompactSidebar();
  const [compactOpen, setCompactOpen] = useState(false);
  const panelId = useId();
  const section = useId();
  const projectHeading = useRef<HTMLButtonElement>(null);
  const disclosure = useRef<HTMLButtonElement>(null);
  const [projectsOpen, setProjectsOpen] = useState(true);
  const pins = useSidebarPins();
  const { organization } = useProjectOrganization();
  const directoryOpen = !compact || compactOpen;
  const activity = useSidebarActivity(desktop && !hidden, workspace, navigation);
  const locked = loading || busy;
  const [openingProject, setOpeningProject] = useState<string>();
  const arriving = Boolean(openingProject && projectSelectionPending);
  const awaitingCatalog = Boolean(
    openingProject && workspace?.path === openingProject && !navigation && !navigationError,
  );
  const waiting = threadSwitchPending || arriving || awaitingCatalog;
  const localRows =
    workspace?.kind === "projectless" ? (navigation?.threads ?? localThreads) : localThreads;
  const threadLocked = loading || (busy && !threadSwitchPending && !arriving);
  useLayoutEffect(() => {
    if (openingProject && !arriving && !awaitingCatalog) setOpeningProject(undefined);
  }, [openingProject, arriving, awaitingCatalog]);
  const [selection, queueSelection] = useState<{
    source: string | undefined;
    arrivingAt: string | undefined;
    path: string;
    id: string | null;
  } | null>(null);
  const [openingThread, setOpeningThread] = useState<{ path: string; id: string }>();
  const opening = selection ?? openingThread;
  function selectDestination(path: string, id: string | null) {
    if (
      !waiting &&
      id !== null &&
      navigation?.activeThreadId === id &&
      (path === workspace?.path || (path === "local-chat:" && workspace?.kind === "projectless"))
    )
      return;
    if (!waiting && !hidden && !threadLocked && path === workspace?.path && id !== null) {
      commitSelection(path, id);
      return;
    }
    queueSelection({
      source: workspace?.path,
      arrivingAt: openingProject,
      path,
      id,
    });
  }
  function commitSelection(path: string, id: string | null) {
    if (id === null) {
      if (!projects.some((project) => project.path === path) && path !== workspace?.path) return;
      if (path !== workspace?.path) setOpeningProject(path);
      onOpenProject(path, null);
      return;
    }
    if (path === workspace?.path) {
      if (
        navigation &&
        navigation.activeThreadId !== id &&
        navigation.threads.some((thread) => thread.id === id)
      ) {
        if (workspace.kind === "projectless") setOpeningProject(path);
        const target = { path, id };
        setOpeningThread(target);
        void onActivate(id).finally(() =>
          setOpeningThread((current) => (current === target ? undefined : current)),
        );
      }
    } else if (path === "local-chat:" && !projectLocked && localRows.some((row) => row.id === id)) {
      setOpeningProject(path);
      void onOpenLocalThread?.(id);
    } else if (!projectLocked && projects.some((project) => project.path === path)) {
      setOpeningProject(path);
      onOpenProject(path, id);
    }
  }
  const commitQueued = useEffectEvent(commitSelection);
  useLayoutEffect(() => {
    if (!selection) return;
    if (
      hidden ||
      threadLocked ||
      (selection.source !== workspace?.path &&
        (!selection.arrivingAt || selection.arrivingAt !== workspace?.path)) ||
      (projectLocked && selection.path !== workspace?.path)
    ) {
      queueSelection(null);
      return;
    }
    if (waiting) return;
    queueSelection(null);
    commitQueued(selection.path, selection.id);
  }, [selection, hidden, threadLocked, waiting, workspace?.path, projectLocked]);
  function openFromSidebar(path: string, id?: string | null) {
    selectDestination(path, id ?? null);
  }
  const projectName =
    workspace?.name ??
    (loading ? navLabels.loading : workspace === null ? navLabels.noProject : navLabels.unknown);
  // The active workspace and registry have independent reads and retry paths.
  const groups =
    workspace &&
    workspace.kind !== "projectless" &&
    !projects.some(({ path }) => path === workspace.path)
      ? [workspace, ...projects]
      : projects;
  const organizedGroups = groupProjects(groups, organization);
  const nextProject = preloadNextProject
    ? organizedGroups
        .flatMap((group) => group.items)
        .find((project) => project.path !== workspace?.path)
    : undefined;
  const canStartChat = canStartNewChat({ busy: locked, workspace, navigation, navigationError });
  async function startNewChat() {
    if (!canStartChat) return;
    queueSelection(null);
    const ready = await prepareNewChat({
      workspace,
      onActivate,
      chooseForNewChat: onChooseForNewChat,
    });
    if (!ready) return;
    activity.close();
    if (compact) {
      disclosure.current?.focus({ preventScroll: true });
      setCompactOpen(false);
    }
    onRevealMainChat();
  }
  const newChat = (
    <button
      className="sidebar-compose"
      type="button"
      onClick={startNewChat}
      {...newChatHint}
      data-hover-tag={
        workspace?.kind === "projectless"
          ? navLabels.newChat
          : workspace
            ? navLabels.newInProject
            : navLabels.newChat
      }
      disabled={!canStartChat}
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
      {navLabels.newChat}
    </button>
  );
  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      id="workspace-sidebar"
      hidden={hidden}
      inert={hidden}
      className="sidebar"
      aria-label={navLabels.sidebar}
    >
      <SidebarHeader
        activityButton={activity.button}
        desktop={desktop}
        searchVisible={!hidden && searchVisible}
        onBodyHit={onBodyHit}
        workspace={workspace}
        projects={groups}
        navigation={navigationError ? null : navigation}
        locked={locked}
        threadLocked={threadLocked}
        projectLocked={projectLocked}
        onOpenProject={openFromSidebar}
        onActivate={(id) => workspace && selectDestination(workspace.path, id)}
      />
      {desktop ? (
        <>
          {!rail && onOpenUsage && (
            <button className="sidebar-home-link" type="button" onClick={onOpenUsage}>
              {navLabels.usage}
            </button>
          )}
          {(!compact || activity.open) && newChat}
          {compact && !activity.open && (
            <button
              ref={disclosure}
              className="sidebar-disclosure"
              type="button"
              aria-expanded={directoryOpen}
              aria-controls={panelId}
              aria-label={navLabels.projectName(projectName)}
              onClick={() => setCompactOpen(!compactOpen)}
            >
              <strong className="sidebar-label" dir="auto">
                {projectName}
              </strong>
              <ChevronIcon className="sidebar-chevron" />
            </button>
          )}
          {activity.open && (
            <SidebarActivityList
              {...activity.listProps}
              pins={pins.pins}
              projects={groups}
              workspace={workspace}
              navigation={navigation}
              locked={locked}
              projectLocked={projectLocked}
              select={async (path, id, sideParent) => {
                queueSelection(null);
                if (onActivity) return onActivity(path, id, sideParent);
                if (path === "local-chat:") return (await onOpenLocalThread?.(id)) ?? false;
                else onOpenProject(path, id);
                onRevealMainChat();
                return true;
              }}
            />
          )}
          <nav
            className="sidebar-projects"
            id={panelId}
            aria-label={navLabels.projectNav}
            hidden={!directoryOpen || activity.open}
          >
            {compact && newChat}
            <SidebarPinned
              onRefresh={onRefresh}
              onEditProject={onEditProject}
              pins={pins}
              projects={groups}
              workspace={workspace}
              navigation={navigationError ? null : navigation}
              locked={locked}
              threadLocked={threadLocked}
              projectLocked={projectLocked}
              onOpenProject={openFromSidebar}
              fallbackFocus={() => projectHeading.current?.focus()}
            />
            {pins.saveError && <Notification type="error">{navLabels.pinError}</Notification>}
            <div className="sidebar-project-heading">
              <h2 className="sidebar-title">
                <button
                  ref={projectHeading}
                  type="button"
                  className="sidebar-section-toggle"
                  aria-controls={section}
                  aria-expanded={projectsOpen}
                  onClick={() => setProjectsOpen(!projectsOpen)}
                >
                  {navLabels.projects} <ChevronIcon className="sidebar-chevron" />
                </button>
              </h2>
              <div className="sidebar-project-actions">
                <button
                  className="sidebar-add-project"
                  type="button"
                  aria-label={navLabels.add}
                  data-hover-tag={navLabels.add}
                  {...folderHint}
                  disabled={locked || projectLocked}
                  onClick={onChoose}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M20 11V8a2 2 0 0 0-2-2h-5l-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6m6-6v7m-3.5-3.5h7" />
                  </svg>
                </button>
              </div>
            </div>
            <div id={section} hidden={!projectsOpen}>
              {projectsError && (
                <SidebarRetry error={projectsError} locked={loading} onRetry={onProjectsRefresh} />
              )}
              {!groups.length && !projectsError && (loading || !projectsLoaded) && (
                <div className="sidebar-notice">
                  <LoadingSkeleton scene="projects" label={navLabels.loading} />
                </div>
              )}
              <div className="sidebar-workspace-list">
                {organizedGroups.flatMap(({ id, name, items }) => [
                  ...(organization.groups.length && items.length
                    ? [
                        <h3 className="sidebar-group-title" key={`group:${id}`}>
                          {name}
                        </h3>,
                      ]
                    : []),
                  ...items.map((project) => (
                    <SidebarProject
                      key={`project:${project.path}`}
                      project={project}
                      pins={pins}
                      active={project.path === workspace?.path}
                      openingId={
                        opening?.path === project.path ? (opening.id ?? undefined) : undefined
                      }
                      preload={project.path === nextProject?.path}
                      visible={directoryOpen && !activity.open && projectsOpen && !loading}
                      paneHidden={hidden}
                      locked={locked}
                      threadLocked={threadLocked}
                      projectLocked={projectLocked}
                      navigation={navigation}
                      threadPreview={project.path === workspace?.path ? threadPreview : null}
                      navigationError={navigationError}
                      onActivate={(id) => selectDestination(project.path, id)}
                      onNewChat={startNewChat}
                      onRefresh={onRefresh}
                      onOpenProject={openFromSidebar}
                      onEditProject={
                        onEditProject && projects.some(({ path }) => path === project.path)
                          ? (remove) => onEditProject(project, remove)
                          : undefined
                      }
                    />
                  )),
                ])}
              </div>
            </div>
          </nav>
        </>
      ) : (
        <nav className="sidebar-preview-nav" aria-label={navLabels.main}>
          <a className="sidebar-home-link" href="#home" aria-current="page">
            {navLabels.home}
          </a>
        </nav>
      )}
      {!rail && (
        <footer className="sidebar-footer">
          <div className="sidebar-environment">
            {desktop ? navLabels.window : navLabels.preview}
          </div>
          <div className="sidebar-settings-actions">
            {onOpenSettings && <SettingsButton onOpen={onOpenSettings} />}
            {updateButton}
          </div>
        </footer>
      )}
    </aside>
  );
}
