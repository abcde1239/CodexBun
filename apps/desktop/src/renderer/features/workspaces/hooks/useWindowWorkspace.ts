import { catalogReads } from "../utils/catalogReads";
import { useWorkspaceThreads } from "./useWorkspaceThreads";
import { workspaceError } from "../utils/workspaceError";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { subscribeDesktopCatalog } from "@renderer/services/workspaces/desktopCatalog";
import { openRegisteredGitWorktree } from "@renderer/services/projectTools/gitWorktree";
import {
  getWorkspace,
  selectWorkspace,
  startLocalChat,
  listSavedProjects,
  listSavedLocalChats,
  openSavedProject,
} from "@renderer/services/workspaces/workspace";
import { createLocalChatWorktree } from "@renderer/services/projectTools/localChatWorktree";
import {
  selectedWorktreeSteps,
  type WorktreeCreationSteps,
  type LocalPreparation,
} from "@shared/git/localChatWorktree.ts";
import type { GitComparisonTip } from "@shared/git/gitComparison.ts";
import type {
  ProjectRoute,
  ThreadRoute,
  Workspace,
  WorkspaceThreads,
} from "@shared/workspace/workspace.ts";

import { textDraftLock } from "../utils/projectPickerLock";

export function useWindowWorkspace() {
  type SelectedWorkspace = Workspace & { selectedLocalThreadId?: string | null };
  const [workspace, setWorkspace] = useState<SelectedWorkspace | null | undefined>();
  const [confirmedRoute, setConfirmedRoute] = useState<{ path: string; navigation: ThreadRoute }>();
  const [loading, setLoading] = useState(isDesktop);
  const [projectChange, setProjectChange] = useState<"route" | "picker" | null>(null);
  const selecting = projectChange !== null;
  const [error, setError] = useState("");
  const [localThreads, setLocalThreads] = useState<WorkspaceThreads["threads"]>();

  const [registry, setRegistry] = useState({
    projects: [] as Workspace[],
    registeredCount: 0,
    loaded: false,
    error: "",
  });
  const [scheduleRead] = useState(catalogReads);
  const [scheduleLocalRead] = useState(catalogReads);
  const localRequest = useRef(0);
  const projectRequest = useRef(0);
  const choosing = useRef(false);
  const readLocalChats = useCallback(() => {
    const request = ++localRequest.current;
    return scheduleLocalRead(async () => {
      if (request !== localRequest.current) return;
      try {
        const rows = await listSavedLocalChats();
        if (request === localRequest.current) setLocalThreads(rows);
      } catch {
        // A failed index read must not discard the previous list or block navigation.
      }
    });
  }, [scheduleLocalRead]);
  const readProjects = useCallback(
    async (background: boolean) => {
      if (!isDesktop) return;
      const request = ++projectRequest.current;
      const read = async () => {
        if (projectRequest.current !== request) return;
        try {
          const result = await listSavedProjects();
          if (projectRequest.current === request) {
            setRegistry({ ...result, loaded: true, error: "" });
          }
        } catch (cause) {
          if (projectRequest.current === request) {
            const error = workspaceError("无法读取项目列表，请重试。", cause);
            setRegistry((previous) => ({ ...previous, error }));
          }
        }
      };
      return background ? scheduleRead(read) : read();
    },
    [scheduleRead],
  );
  const refreshProjects = useCallback(() => {
    if (isDesktop) void readLocalChats();
    return readProjects(false);
  }, [readLocalChats, readProjects]);
  useEffect(() => {
    const unsubscribe = subscribeDesktopCatalog(({ scope }) => {
      if (!isDesktop || scope === "threads") return;
      void readLocalChats();
      if (scope !== "localChats") void readProjects(true);
    });
    void readProjects(true);
    if (isDesktop) void readLocalChats();
    return () => {
      unsubscribe();
      projectRequest.current++;
      localRequest.current++;
    };
  }, [readLocalChats, readProjects]);

  const threads = useWorkspaceThreads(
    workspace?.path,
    workspace?.kind !== "projectless",
    workspace?.selectedLocalThreadId,
    localThreads,
    confirmedRoute?.path === workspace?.path ? confirmedRoute?.navigation : undefined,
    projectChange === "picker",
  );
  useLayoutEffect(() => {
    if (confirmedRoute) setConfirmedRoute(undefined);
  }, [confirmedRoute]);
  const [navigationLock, setNavigationLock] = useState("");
  // Thread changes remount only Chat; project changes also discard the side-chat pane.
  const [projectNavigationLock, setProjectNavigationLock] = useState("");
  const busy = loading || selecting || threads.switching || Boolean(navigationLock);

  useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    async function read() {
      try {
        const current = await getWorkspace();
        if (active) setWorkspace(current);
      } catch (cause) {
        if (active) setError(workspaceError("读取当前项目失败，请重新选择项目文件夹。", cause));
      } finally {
        if (active) setLoading(false);
      }
    }
    void read();
    return () => {
      active = false;
    };
  }, []);

  const changeProject = useCallback(
    async (
      load: () => Promise<(ProjectRoute & SelectedWorkspace) | null>,
      options?: {
        accept?: (target: Workspace) => void;
        errorHint?: string;
        updatesRegistry?: boolean;
        usesFolderPicker?: boolean;
      },
    ) => {
      const carryingText = options?.accept && navigationLock === textDraftLock;
      if (
        !isDesktop ||
        loading ||
        selecting ||
        threads.switching ||
        (navigationLock && !carryingText) ||
        projectNavigationLock ||
        choosing.current
      )
        return false;
      choosing.current = true;
      setProjectChange(options?.usesFolderPicker ? "picker" : "route");
      try {
        const selected = await load();
        if (selected) {
          if (selected.path !== workspace?.path) options?.accept?.(selected);
          const { navigation, ...target } = selected;
          setConfirmedRoute(navigation ? { path: target.path, navigation } : undefined);
          setWorkspace(target);
          setError("");
          if (options?.updatesRegistry) void refreshProjects();
        }
        return Boolean(selected);
      } catch (cause) {
        setError(
          workspaceError(options?.errorHint ?? "打开项目失败，请检查项目文件夹后重试。", cause),
        );
        return false;
      } finally {
        choosing.current = false;
        setProjectChange(null);
      }
    },
    [
      workspace?.path,
      loading,
      selecting,
      threads.switching,
      navigationLock,
      projectNavigationLock,
      refreshProjects,
    ],
  );

  function choose() {
    return changeProject(selectWorkspace, { updatesRegistry: true, usesFolderPicker: true });
  }
  function chooseForNewChat() {
    return workspace
      ? changeProject(() => selectWorkspace({ threadId: null }), {
          updatesRegistry: true,
          usesFolderPicker: true,
        })
      : changeProject(startLocalChat);
  }
  function onOpenProject(path: string, id: string | null = null) {
    if (busy || choosing.current) return;
    if (workspace?.path === path) {
      void threads.activate(id);
      return;
    }
    void changeProject(() => openSavedProject(path, id));
  }

  function onOpenRegisteredWorktree(workspacePath: string, worktreePath: string) {
    if (
      !workspace ||
      workspace.kind === "projectless" ||
      workspace.path !== workspacePath ||
      workspacePath === worktreePath
    )
      return Promise.resolve(false);
    return changeProject(() => openRegisteredGitWorktree(workspacePath, worktreePath));
  }

  const { activate } = threads;
  const onActivate = useCallback(
    async (id: string | null, feedback?: { reportError?: boolean }) => {
      if (busy || choosing.current) return false;
      if (workspace?.kind === "projectless") {
        if (id !== null && id === threads.navigation?.activeThreadId) return false;
        return changeProject(() => startLocalChat(id ?? undefined));
      }
      const changed = await activate(id, id === null, feedback?.reportError);
      if (changed) setError("");
      return changed;
    },
    [activate, busy, workspace, changeProject, threads.navigation?.activeThreadId],
  );

  async function openBodySearchThread(path: string, id: string) {
    if (busy || choosing.current) return;
    const currentPath = workspace?.kind === "projectless" ? "local-chat:" : workspace?.path;
    if (currentPath === path && threads.navigation?.activeThreadId === id) return workspace?.path;
    if (workspace?.path === path) return (await onActivate(id)) ? path : undefined;
    let selectedPath: string | undefined;
    const opened = await changeProject(async () => {
      const selected = await (path === "local-chat:"
        ? startLocalChat(id)
        : openSavedProject(path, id));
      selectedPath = selected?.path;
      return selected;
    });
    if (opened) return selectedPath;
  }

  return {
    reportThreadError: setError,
    workspace,
    localThreads: localThreads ?? [],
    openLocalThread: (id: string) =>
      workspace?.kind === "projectless" ? onActivate(id) : changeProject(() => startLocalChat(id)),
    openBodySearchThread,
    projects: registry.projects,
    projectsLoaded: registry.loaded,
    registeredProjectCount: registry.registeredCount,
    projectsError: registry.error,
    refreshProjects,
    applyProjectEdit(path: string, updated: Workspace | null) {
      setWorkspace((active) => (active?.path === path ? updated : active));
      setRegistry((previous) => {
        const replacement = updated?.path === path ? updated : null;
        const index = previous.projects.findIndex((project) => project.path === path);
        if (index === -1) return previous;
        const projects = [...previous.projects];
        if (replacement) projects[index] = replacement;
        else projects.splice(index, 1);
        return {
          ...previous,
          projects,
          registeredCount: previous.registeredCount - (replacement ? 0 : 1),
        };
      });
      void refreshProjects();
    },
    onOpenProject,
    onOpenRegisteredWorktree,
    desktop: isDesktop,
    loading,
    selecting,
    error,
    choose,
    chooseForNewChat,
    pickProjectless(accept: (target: Workspace) => void) {
      if (workspace && threads.navigation?.activeThreadId !== null) return Promise.resolve(false);
      return changeProject(startLocalChat, { accept });
    },
    pickNewChatWorktree(
      base: GitComparisonTip,
      accept: (target: Workspace, preparation: LocalPreparation) => void,
      steps?: WorktreeCreationSteps,
    ) {
      if (
        !workspace ||
        workspace.kind === "projectless" ||
        threads.navigation?.activeThreadId !== null
      )
        return Promise.resolve(false);
      let preparation: LocalPreparation = { status: "missing" };
      return changeProject(
        async () => {
          const target = await createLocalChatWorktree({
            workspacePath: workspace.path,
            base,
            ...selectedWorktreeSteps(steps),
          });
          if (!target) return null;
          preparation = target.preparation;
          return target.workspace;
        },
        {
          accept: (target) => accept(target, preparation),
          errorHint: "无法完成新的工作树聊天。",
          updatesRegistry: true,
        },
      );
    },
    pickNewChatProject(path: string | null, accept: (target: Workspace) => void) {
      if (
        threads.navigation?.activeThreadId !== null ||
        (path !== null && !registry.projects.some((p) => p.path === path))
      )
        return Promise.resolve(false);
      return changeProject(
        () => (path === null ? selectWorkspace({ threadId: null }) : openSavedProject(path, null)),
        { accept, updatesRegistry: path === null, usesFolderPicker: path === null },
      );
    },
    ...threads,
    busy,
    navigationLock,
    setNavigationLock,
    projectNavigationLock,
    setProjectNavigationLock,
    onActivate,
  };
}

type WindowState = ReturnType<typeof useWindowWorkspace>;
type OptionalWorkspaceActions =
  | "reportThreadError"
  | "localThreads"
  | "openLocalThread"
  | "openBodySearchThread"
  | "pickNewChatWorktree"
  | "pickNewChatProject"
  | "pickProjectless"
  | "applyProjectEdit"
  | "routeHistory"
  | "onOpenRegisteredWorktree";
export type WindowWorkspace = Omit<WindowState, OptionalWorkspaceActions | "sidebarThreadPreview"> &
  Partial<Pick<WindowState, OptionalWorkspaceActions>>;
