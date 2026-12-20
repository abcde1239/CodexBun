import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { switchingThreadLock } from "@renderer/features/workspaces/utils/projectPickerLock";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ComposerSlashAction } from "@renderer/features/composer/hooks/useComposerSuggestions";
import { usePluginPromptHandoff, type NewChatPromptDraft } from "../hooks/usePluginPromptHandoff";

import type { LocalPreparation } from "@shared/git/localChatWorktree.ts";
import type {
  ChatDraftHandoff,
  SavedChatDraft,
} from "@renderer/features/threads/hooks/useChatRouteState";
import { Chat } from "@renderer/features/threads/components/Chat";
import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";

import { HeaderThreadActions } from "./HeaderThreadActions";
import { WorkspaceLanding } from "./WorkspaceLanding";

import { ProjectWorkbench, type MainChatReveal } from "./ProjectWorkbench";

export type ChatRoute = {
  id: number;
  path: string;
  threadId?: string;
  keepAlive: boolean;
  lastUsed: number;
  retained: boolean;
  parkedBytes?: number;
  pendingText?: string;
  draftHandoff?: ChatDraftHandoff;
};

type ChatRoutes = {
  path?: string;
  firstSendBound?: boolean;
  version: number;
  navigation: WindowWorkspace["navigation"];
  staleNavigation: WindowWorkspace["navigation"];
  activeId?: number;
  nextId: number;
  entries: ChatRoute[];
};

export const MAX_KEEP_ALIVE_ROUTES = 8;
const parkedHistoryBudget = 24 * 1024 * 1024;
const quickReturnMs = 10_000;

// Pack recent idle conversations first. A single oversized thread should not flush
// every smaller chat. The foreground and live controllers never compete for space.
export function trimParkedHistory(entries: ChatRoute[], activeId: number | undefined) {
  let remaining = parkedHistoryBudget;
  const remove = new Set<number>();
  const idle = entries.filter(
    (route) =>
      route.id !== activeId &&
      route.keepAlive &&
      !route.retained &&
      route.pendingText === undefined &&
      route.parkedBytes,
  );
  for (const route of idle.sort((a, b) => b.lastUsed - a.lastUsed)) {
    const bytes = route.parkedBytes ?? 0;
    if (bytes > remaining) remove.add(route.id);
    else remaining -= bytes;
  }
  return remove.size ? entries.filter((route) => !remove.has(route.id)) : entries;
}

export function trimKeepAliveRoutes(entries: ChatRoute[], activeId: number | undefined) {
  let result = entries;
  while (result.length > MAX_KEEP_ALIVE_ROUTES) {
    const candidates = result.filter(
      (route) => route.id !== activeId && route.keepAlive && !route.retained,
    );
    if (!candidates.length) break;
    const victim = candidates.reduce((oldest, route) =>
      route.lastUsed < oldest.lastUsed ? route : oldest,
    );
    result = result.filter((route) => route.id !== victim.id);
  }
  return result;
}

export function Home({
  desktop,
  workspace,
  loading,
  selecting,
  error,
  choose,
  busy,
  selectionVersion,
  navigation,
  routeHistory,
  navigationError,
  setNavigationLock,
  navigationLock,
  projectNavigationLock,
  setProjectNavigationLock,
  onOpenRegisteredWorktree,
  refresh,
  onActivate,
  switching,
  mainChatReveal,
  bodySearchNotice,
  projects,
  projectsLoaded,
  registeredProjectCount,
  pickNewChatProject,
  pickNewChatWorktree,
  pickProjectless,
  projectsError,
  refreshProjects,
  onNewChat,
  onOpenUsage,
  newChatPrompt,
}: WindowWorkspace & {
  mainChatReveal?: MainChatReveal;
  bodySearchNotice?: string;
  onNewChat?: () => void;
  onOpenUsage?: () => void;
  newChatPrompt?: NewChatPromptDraft;
}) {
  const [interruptedBlankDrafts] = useState(() => new Map<string, string>());
  const [threadDrafts] = useState(() => new Map<string, SavedChatDraft>());
  const [carriedDraft, setCarriedDraft] = useState<{ path: string; text: string } | null>(null);
  const [routes, setRoutes] = useState<ChatRoutes>(() => ({
    version: -1,
    navigation: null,
    staleNavigation: null,
    nextId: 0,
    entries: [],
  }));
  const routeClock = useRef(0);
  const path = workspace?.path;
  const changedPath = routes.path !== path;
  // The workspace changes a render before its navigation hook clears the old snapshot.
  const staleNavigation = changedPath ? routes.navigation : routes.staleNavigation;
  const currentNavigation = navigation === staleNavigation ? null : navigation;
  const activeThreadId = currentNavigation?.activeThreadId ?? null;
  const savedThreadId = activeThreadId ?? undefined;
  const activeRoute = routes.entries.find((route) => route.id === routes.activeId);

  if (changedPath || routes.version !== selectionVersion || routes.navigation !== navigation) {
    const replacing =
      changedPath ||
      routes.version !== selectionVersion ||
      (activeRoute?.threadId !== undefined &&
        currentNavigation !== null &&
        activeRoute.threadId !== savedThreadId);
    let entries = replacing ? routes.entries.filter((route) => route.keepAlive) : routes.entries;
    if (changedPath) entries = entries.filter((route) => route.pendingText === undefined);
    let active = replacing ? undefined : activeRoute;
    let firstSendBound = !replacing && routes.firstSendBound;
    let nextId = routes.nextId;
    if (path !== undefined) {
      const pending =
        !changedPath && activeRoute?.pendingText !== undefined ? activeRoute : undefined;
      // A warm project visit has an editor of its own until the host identifies the route.
      // Keep parked threads out of the pending editor, even when one will become the target.
      const awaitingCatalog = !currentNavigation && entries.some((route) => route.path === path);
      if (pending && !currentNavigation) active = pending;
      if (pending && currentNavigation) {
        active = savedThreadId
          ? entries.find((route) => route.path === path && route.threadId === savedThreadId)
          : undefined;
        if (active) {
          const confirmed = {
            ...active,
            draftHandoff: { id: pending.id, text: pending.pendingText ?? "" },
          };
          entries = entries
            .filter((route) => route !== pending)
            .map((route) => (route === active ? confirmed : route));
          active = confirmed;
        } else {
          const confirmed = { ...pending, pendingText: undefined, threadId: savedThreadId };
          entries = entries.map((route) => (route === pending ? confirmed : route));
          active = confirmed;
        }
      }
      if (!active && savedThreadId !== undefined) {
        active = entries.find((route) => route.path === path && route.threadId === savedThreadId);
      }
      if (!active) {
        active = {
          id: nextId++,
          path,
          threadId: savedThreadId,
          keepAlive: true,
          lastUsed: ++routeClock.current,
          retained: false,
          ...(awaitingCatalog
            ? { pendingText: carriedDraft?.path === path ? carriedDraft.text : "" }
            : {}),
        };
        entries = [...entries, active];
      } else if (!active.threadId && savedThreadId) {
        // First-send binding does not replace the route or its request state.
        firstSendBound =
          routes.navigation !== routes.staleNavigation &&
          routes.navigation?.activeThreadId === null;
        const bound = { ...active, threadId: savedThreadId };
        entries = entries.map((route) => (route === active ? bound : route));
        active = bound;
      }
    }

    if (active && active.id !== routes.activeId) {
      const touched = { ...active, keepAlive: true, lastUsed: ++routeClock.current };
      entries = entries.map((route) => (route.id === active!.id ? touched : route));
      active = touched;
    }
    // The temporary editor does not compete with the parked route it may hand off to.
    if (active?.pendingText === undefined) entries = trimKeepAliveRoutes(entries, active?.id);

    setRoutes({
      path,
      firstSendBound,
      version: selectionVersion,
      navigation,
      staleNavigation: navigation === staleNavigation ? staleNavigation : null,
      activeId: active?.id,
      nextId,
      entries,
    });
  }

  useEffect(() => {
    // Do not compete with the temporary editor or evict during rapid back/forward.
    if (activeRoute?.pendingText !== undefined) return;
    const entries = trimParkedHistory(routes.entries, routes.activeId);
    if (entries === routes.entries) return;
    const timer = setTimeout(() => {
      setRoutes((current) => (current === routes ? { ...current, entries } : current));
    }, quickReturnMs);
    return () => clearTimeout(timer);
  }, [routes, activeRoute?.pendingText]);

  const setRouteRetention = useCallback((id: number, retained: boolean, parkedBytes?: number) => {
    setRoutes((current) => {
      const active = current.entries.find((route) => route.id === id);
      if (!active) return current;
      const bytes = parkedBytes ?? active.parkedBytes;
      if (active.retained === retained && active.parkedBytes === bytes) return current;
      return {
        ...current,
        entries: current.entries.map((route) =>
          route === active ? { ...route, keepAlive: true, retained, parkedBytes: bytes } : route,
        ),
      };
    });
  }, []);
  function editPendingDraft(id: number, text: string) {
    setRoutes((current) => {
      if (current.activeId !== id) return current;
      return {
        ...current,
        entries: current.entries.map((route) =>
          route.id === id && route.pendingText !== undefined
            ? { ...route, pendingText: text }
            : route,
        ),
      };
    });
  }
  const [worktreePreparation, setWorktreePreparation] = useState<{
    path: string;
    value: LocalPreparation;
  } | null>(null);
  // The local configuration snapshot is limited to the destination and this handoff.
  useLayoutEffect(() => {
    if (worktreePreparation && worktreePreparation.path !== path) setWorktreePreparation(null);
  }, [path, worktreePreparation]);
  // Consume only after the destination has mounted a chat, including delayed route selection.
  useLayoutEffect(() => {
    if (activeRoute && carriedDraft?.path === path) setCarriedDraft(null);
  }, [activeRoute, carriedDraft, path]);
  const showChat = desktop && !loading && workspace;
  const { promptHandoff, verifyingPluginReference, unattachedRoute } = usePluginPromptHandoff(
    newChatPrompt,
    {
      path,
      projectless: workspace?.kind === "projectless",
      selectionVersion,
      chatVisible: Boolean(showChat),
      selecting,
      switching,
      loading,
      navigationError,
      confirmedThreadId: currentNavigation?.activeThreadId,
      activeRoute,
    },
  );
  const notice = (
    <>
      {error && (
        <p role="alert" className="home-error">
          {error}
        </p>
      )}
      {bodySearchNotice && (
        <p role="status" className="home-error">
          {bodySearchNotice}
        </p>
      )}
      {activeRoute && activeRoute.id === unattachedRoute && !activeRoute.threadId && (
        <p role="status" className="home-error">
          无法添加插件引用。此次仅插入示例文本。
        </p>
      )}
    </>
  );
  function renderWorkbench(
    threadActions: ReactNode,
    threadSlashActions: readonly ComposerSlashAction[],
  ) {
    if (!showChat) return null;
    return (
      <ProjectWorkbench
        threadActions={threadActions}
        workspace={workspace}
        preparation={worktreePreparation?.path === path ? worktreePreparation?.value : undefined}
        preparationBlocked={selecting || switching || Boolean(projectNavigationLock)}
        notice={notice}
        navigationLock={switching ? switchingThreadLock : navigationLock || projectNavigationLock}
        projectSelectionPending={selecting}
        onOpenUsage={onOpenUsage}
        onProjectNavigationLock={setProjectNavigationLock}
        onOpenRegisteredWorktree={onOpenRegisteredWorktree}
        busy={busy}
        mainChatReveal={mainChatReveal}
        selectionVersion={selectionVersion}
        contentLayoutRoute={currentNavigation ? routes.activeId : undefined}
        activeThreadId={activeThreadId}
        firstSendBound={routes.firstSendBound}
        onActivate={onActivate}
      >
        {(
          threadSummary,
          onOpenProjectFile,
          slashActions,
          onReviewVisible,
          reviewSummaryButton,
          turnReviewSidebar,
          onReadChildRoute,
        ) => (
          <>
            {routes.entries.map((route) => {
              const foreground = route.id === routes.activeId;
              return (
                <Chat
                  key={route.id}
                  route={{
                    id: route.id,
                    foreground,
                    savedThreadId: route.threadId,
                    onRetentionChange: setRouteRetention,
                  }}
                  registeredProject={foreground && workspace.kind !== "projectless"}
                  projectlessThreadId={
                    foreground && workspace.kind === "projectless"
                      ? currentNavigation?.activeThreadId
                      : undefined
                  }
                  workspacePath={route.path}
                  routeHistory={
                    foreground &&
                    route.threadId &&
                    (routeHistory === null || routeHistory?.threadId === route.threadId)
                      ? routeHistory
                      : undefined
                  }
                  turnReveal={
                    foreground &&
                    mainChatReveal?.target?.path === route.path &&
                    mainChatReveal.target.threadId === activeThreadId
                      ? { turnId: mainChatReveal.target.turnId, finish: mainChatReveal.finish }
                      : undefined
                  }
                  projectHome={
                    foreground &&
                    (currentNavigation ? activeThreadId === null : navigationError ? false : null)
                  }
                  projectPickerDraft={
                    route.pendingText ??
                    (foreground && carriedDraft && carriedDraft.path === path
                      ? carriedDraft.text
                      : "")
                  }
                  draftHandoff={(foreground && promptHandoff) || route.draftHandoff}
                  verifyingPluginReference={foreground && verifyingPluginReference}
                  onEditPendingDraft={
                    route.pendingText !== undefined
                      ? (text) => editPendingDraft(route.id, text)
                      : undefined
                  }
                  interruptedBlankDrafts={
                    route.pendingText === undefined ? interruptedBlankDrafts : undefined
                  }
                  threadDraft={
                    route.threadId
                      ? {
                          key: JSON.stringify([
                            route.path.startsWith("local-chat:") ? "local-chat:" : route.path,
                            route.threadId,
                          ]),
                          threadId: route.threadId,
                          drafts: threadDrafts,
                        }
                      : undefined
                  }
                  projectPicker={
                    foreground && pickNewChatProject
                      ? {
                          projectless: workspace.kind === "projectless",
                          pickWorktree:
                            workspace.kind !== "projectless" && pickNewChatWorktree
                              ? (base, text, steps) =>
                                  pickNewChatWorktree(
                                    base,
                                    (target, preparation) => {
                                      setCarriedDraft({ path: target.path, text });
                                      setWorktreePreparation({
                                        path: target.path,
                                        value: preparation,
                                      });
                                    },
                                    steps,
                                  )
                              : undefined,
                          pickProjectless:
                            pickProjectless &&
                            ((text) =>
                              pickProjectless((target) =>
                                setCarriedDraft({ path: target.path, text }),
                              )),
                          projects,
                          projectsLoaded,
                          projectsError,
                          refreshProjects,
                          blocked: Boolean(projectNavigationLock) || selecting || switching,
                          pick: (path, text) =>
                            pickNewChatProject(path, (target) => {
                              setCarriedDraft({ path: target.path, text });
                            }),
                        }
                      : undefined
                  }
                  workspaceName={foreground ? workspace.name : undefined}
                  reviewSummaryButton={foreground ? reviewSummaryButton : undefined}
                  onReviewVisible={foreground ? onReviewVisible : undefined}
                  turnReviewSidebar={foreground ? turnReviewSidebar : undefined}
                  threadSummary={foreground ? threadSummary : undefined}
                  onReadChildRoute={foreground ? onReadChildRoute : undefined}
                  onOpenProjectFile={foreground ? onOpenProjectFile : undefined}
                  onOpenReviewThread={
                    foreground ? (id) => void onActivate(id, { reportError: true }) : undefined
                  }
                  slashActions={
                    foreground
                      ? route.path === workspace.path &&
                        route.threadId === activeThreadId &&
                        threadSlashActions.length
                        ? [...(slashActions ?? []), ...threadSlashActions]
                        : slashActions
                      : undefined
                  }
                  navigationPending={
                    foreground &&
                    (selecting ||
                      switching ||
                      (!currentNavigation && !navigationError) ||
                      route.pendingText !== undefined)
                  }
                  onNewChat={
                    foreground && route.threadId && route.threadId === activeThreadId
                      ? onNewChat
                      : undefined
                  }
                  onNavigationLock={foreground ? setNavigationLock : undefined}
                  onTurnSettled={foreground ? refresh : undefined}
                />
              );
            })}
            {(!activeRoute || (activeRoute.pendingText !== undefined && navigationError)) &&
              (navigationError ? (
                <div>
                  <p role="alert" className="home-error">
                    {navigationError}
                  </p>
                  <button type="button" onClick={() => void refresh()}>
                    重新读取对话列表
                  </button>
                </div>
              ) : (
                <div className="chat-route-wait" role="status">
                  <LoadingSkeleton key={path} scene="chat" label="正在同步会话列表" />
                </div>
              ))}
          </>
        )}
      </ProjectWorkbench>
    );
  }
  if (showChat)
    return (
      <HeaderThreadActions
        workspace={workspace}
        navigation={currentNavigation}
        busy={busy}
        projectNavigationLock={projectNavigationLock}
        commandsBlocked={selecting || switching || !!navigationLock}
        refresh={refresh}
        render={renderWorkbench}
      />
    );
  return (
    <WorkspaceLanding
      desktop={desktop}
      workspace={workspace}
      loading={loading}
      projects={projects}
      projectsLoaded={projectsLoaded}
      registeredProjectCount={registeredProjectCount}
      projectsError={projectsError}
      refreshProjects={refreshProjects}
      choose={choose}
      onProjectless={pickProjectless && (() => void pickProjectless(() => {}))}
      selecting={selecting}
      busy={busy || Boolean(projectNavigationLock)}
      notice={notice}
    />
  );
}
