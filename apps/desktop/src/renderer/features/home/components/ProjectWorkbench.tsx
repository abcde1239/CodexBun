import type { ExternalAnswerDraft } from "@renderer/features/threads/components/Chat";
import type { ExternalTaskRoute } from "@renderer/features/externalAgents/ExternalChildren";
import {
  ExternalTaskPanel,
  ParentBackIcon,
} from "@renderer/features/sidechat/components/ExternalTaskPanel";
import { AskInSideChat } from "@renderer/interactions/selection/TextSelection";
import { Notification } from "@renderer/features/app/components/Notification";
import { threadSummary as summaryLabels } from "../../threads/locale";
import { useMotionEnabled } from "@renderer/features/settings/preferences/motionPreference";
import { useFileDestination } from "@renderer/features/settings/preferences/browserPreferences";
import { useDefaultFullView } from "@renderer/features/settings/preferences/fullViewPreference";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { LocalPreparationPanel } from "@renderer/features/workspaces/components/LocalPreparationPanel";
import type { LocalPreparation } from "@shared/git/localChatWorktree";
import { AgentAvatar } from "@renderer/features/threads/components/activity/AgentAvatar";
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import {
  ProjectTools,
  type ProjectToolRequest,
} from "@renderer/features/projectTools/components/ProjectTools";
import { initialDocumentRange } from "@renderer/features/files/components/DocumentReader";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import {
  registerSkillFilePane,
  type SkillFile,
} from "@renderer/features/projectTools/skillFileNavigation";
import { tools } from "@renderer/features/projectTools/components/TabStrip";
import type { ComposerSlashAction } from "@renderer/features/composer/hooks/useComposerSuggestions";
import type { ChildThreadRoute, Workspace } from "@shared/workspace/workspace";
import type { ChatState } from "@renderer/features/threads/state/chatState";

import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import {
  ThreadSummary,
  ThreadSummaryTrigger,
  useSummaryRepository,
} from "@renderer/features/threads/components/navigation/ThreadSummary";

import { usePreviewReadingPosition } from "../hooks/usePreviewReadingPosition";
import { ThreadStatusDialog } from "./ThreadStatusDialog";

export type MainChatReveal = {
  side?: { path: string; parent: string; id: string };
  finish: (found?: boolean) => void;
  target?: { path: string; threadId: string; turnId: string };
};

function toolsWereOpen(path: string) {
  try {
    return localStorage.getItem("codexBun.tools.open:" + path) === "1";
  } catch {
    return false;
  }
}

export function ProjectWorkbench({
  threadActions,
  workspace,
  notice,
  preparation,
  preparationBlocked,
  navigationLock,
  projectSelectionPending,
  onProjectNavigationLock,
  onOpenRegisteredWorktree,
  busy,
  mainChatReveal,
  selectionVersion,
  contentLayoutRoute,
  activeThreadId,
  onActivate,
  onOpenUsage,
  onUseExternalAnswer,
  children,
}: {
  workspace: Workspace;
  threadActions: ReactNode;
  notice: ReactNode;
  preparation?: LocalPreparation;
  preparationBlocked?: boolean;
  navigationLock: WindowWorkspace["navigationLock"];
  projectSelectionPending: boolean;
  onProjectNavigationLock: WindowWorkspace["setProjectNavigationLock"];
  onOpenRegisteredWorktree?: WindowWorkspace["onOpenRegisteredWorktree"];
  busy: boolean;
  mainChatReveal?: MainChatReveal;
  selectionVersion: number;
  contentLayoutRoute?: number;
  activeThreadId: string | null;
  onActivate: WindowWorkspace["onActivate"];
  onOpenUsage?: () => void;
  onUseExternalAnswer?: ExternalAnswerDraft;
  children: (
    threadSummary: ((turns: ChatState["turns"], onAddSource?: () => void) => ReactNode) | undefined,
    onOpenProjectFile: ((path: string, line?: number, endLine?: number) => void) | undefined,
    slashActions: readonly ComposerSlashAction[] | undefined,
    onReviewVisible: (visible: boolean) => void,
    reviewSummaryButton: ReactNode,
    turnReviewSidebar?: {
      panelOpen: boolean;
      visible: boolean;
      mount: HTMLDivElement | null;
      open: (opener: HTMLButtonElement) => void;
      close: () => void;
    },
    onReadChildRoute?: (threadId: string, childRoute: ChildThreadRoute) => void,
  ) => ReactNode;
}) {
  const hasThread = !!activeThreadId;
  const projectless = workspace.kind === "projectless";
  const [open, setOpen] = useState(() => !projectless && toolsWereOpen(workspace.path));
  const previousPane = useRef({ path: workspace.path, open });
  useLayoutEffect(() => {
    const previous = previousPane.current;
    previousPane.current = { path: workspace.path, open };
    if (projectless || previous.path !== workspace.path || previous.open === open) return;
    try {
      const key = "codexBun.tools.open:" + workspace.path;
      if (open) localStorage.setItem(key, "1");
      else localStorage.removeItem(key);
    } catch {
      // The pane still works when window storage is unavailable.
    }
  }, [open, projectless, workspace.path]);
  const [sideDrafts] = useState(() => new Map<string, string>());
  const [turnReviewMount, setTurnReviewMount] = useState<HTMLDivElement | null>(null);
  const [reviewTabVisible, setReviewTabVisible] = useState(false);
  const [turnReviewRoute, setTurnReviewRoute] = useState<string>();
  const [reviewVisible, setReviewVisible] = useState(false);
  const [changesActive, setChangesActive] = useState(false);
  const [changesFullView, setChangesFullView] = useState(false);
  const [summaryCoveredByChanges, setSummaryCoveredByChanges] = useState<string>();
  const onChangesActive = useCallback((active: boolean) => {
    setChangesActive(active);
    setChangesFullView(false);
    if (!active) setSummaryCoveredByChanges(undefined);
  }, []);
  const auxiliary = open || reviewVisible;
  const defaultFullView = useDefaultFullView().value === "on";
  const newChatFullView = contentLayoutRoute !== undefined && !activeThreadId && defaultFullView;
  const [layout, setLayout] = useState({
    route: contentLayoutRoute,
    initialFull: false,
    full: false,
  });
  const expanded = open && (changesActive ? changesFullView : layout.full);
  if (layout.route !== contentLayoutRoute) {
    setLayout({ route: contentLayoutRoute, initialFull: false, full: false });
  }
  function toggleFullView() {
    if (changesActive) setChangesFullView((full) => !full);
    else setLayout((current) => ({ ...current, full: !current.full }));
  }
  const [summaries, setSummaries] = useState<Record<string, "open" | "closed">>({});
  const [toolRequest, setToolRequest] = useState<ProjectToolRequest>();
  const [workbenchPath, setWorkbenchPath] = useState(workspace.path);
  // Reset project UI as before without remounting Home's live chat controllers.
  if (workbenchPath !== workspace.path) {
    setWorkbenchPath(workspace.path);
    setOpen(!projectless && toolsWereOpen(workspace.path));
    setReviewVisible(false);
    setTurnReviewRoute(undefined);
    setToolRequest(undefined);
    setChangesActive(false);
    setChangesFullView(false);
    setSummaryCoveredByChanges(undefined);
  }
  const summaryKey = JSON.stringify([workspace.path, activeThreadId]);
  const summaryMode = summaries[summaryKey];
  const setSummaryMode = useCallback(
    (mode: "open" | "closed") => {
      if (activeThreadId) setSummaries((current) => ({ ...current, [summaryKey]: mode }));
    },
    [activeThreadId, summaryKey],
  );
  const summaryRoute = JSON.stringify([workspace.path, activeThreadId, selectionVersion]);
  // Keep the live Codex controller mounted. Never activate an A2A id as a Core thread.
  const [visit, setVisit] = useState<{
    route: string;
    task: ExternalTaskRoute;
    opener: HTMLElement;
    scrollTop?: number;
  }>();
  const external =
    visit?.route === summaryRoute && !projectless && !mainChatReveal ? visit : undefined;
  if (visit && !external) setVisit(undefined);
  const [statusRoute, setStatusRoute] = useState<string>();
  const statusOpen = statusRoute === summaryRoute;
  if (statusRoute !== undefined && !statusOpen) setStatusRoute(undefined);
  const summaryCovered = open && summaryCoveredByChanges === summaryRoute;
  const repository = useSummaryRepository(
    workspace.path,
    !projectless && summaryMode === "open" ? summaryRoute : null,
  );
  const hasTurnReview = turnReviewRoute === summaryRoute;
  const summaryVisible = hasThread && !summaryCovered && summaryMode === "open";
  const motionEnabled = useMotionEnabled();
  // Only retain pixels for the closing transition, never across a route change.
  const [painted, setPainted] = useState<{
    path: string;
    thread: string | null;
    version: number;
  }>();
  useLayoutEffect(() => {
    if (summaryVisible) {
      setPainted({ path: workspace.path, thread: activeThreadId, version: selectionVersion });
    } else if (motionEnabled) {
      const timeout = window.setTimeout(() => setPainted(undefined), 160);
      return () => window.clearTimeout(timeout);
    } else setPainted(undefined);
  }, [summaryVisible, workspace.path, activeThreadId, selectionVersion, motionEnabled]);
  const keepSummary =
    painted?.thread === activeThreadId &&
    painted?.path === workspace.path &&
    painted?.version === selectionVersion;
  const returnTarget = useRef<HTMLElement | null>(null);
  const captureReadingPosition = usePreviewReadingPosition(open, toolRequest);
  const summaryId = useId();
  const summaryTrigger = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const mainPane = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const childVisits = useRef(
    new Map<string, { parent: string; child: string; name?: string; scrollTop?: number }>(),
  );
  const priorThread = useRef<string | null>(activeThreadId);
  const [returningChild, setReturningChild] = useState<{ id: string; version: number }>();
  const [childRoute, setChildRoute] = useState<{
    scope: string;
    value: ChildThreadRoute;
  }>();
  const onReadChildRoute = useCallback(
    (threadId: string, value: ChildThreadRoute) => {
      if (threadId === activeThreadId) setChildRoute({ scope: summaryRoute, value });
    },
    [activeThreadId, summaryRoute],
  );
  const activeChild =
    activeThreadId && workbenchPath === workspace.path
      ? childVisits.current.get(activeThreadId)
      : undefined;
  const childParent =
    (childRoute?.scope === summaryRoute ? childRoute.value.parentThreadId : undefined) ??
    activeChild?.parent;
  useLayoutEffect(() => {
    const previous = priorThread.current;
    priorThread.current = activeThreadId;
    const visit = previous ? childVisits.current.get(previous) : undefined;
    if (activeThreadId && visit?.parent === activeThreadId) {
      setSummaryMode("open");
      setReturningChild({ id: visit.child, version: selectionVersion });
    } else if (activeChild && previous !== activeThreadId && activeChild.parent === previous) {
      summaryTrigger.current?.focus({ preventScroll: true });
    }
  }, [activeChild, activeThreadId, selectionVersion, setSummaryMode]);

  function visibleTranscript() {
    return Array.from(
      mainPane.current?.querySelectorAll<HTMLElement>(".chat-transcript") ?? [],
    ).find((viewport) => !viewport.closest("[hidden]"));
  }

  async function openChild(child: string, name?: string) {
    if (
      projectless ||
      busy ||
      projectSelectionPending ||
      !activeThreadId ||
      child === activeThreadId
    )
      return false;
    const previous = childVisits.current.get(child);
    const viewport = visibleTranscript();
    // A reader following the tail should continue following the newest messages on return.
    const scrollTop =
      viewport?.clientHeight &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1
        ? viewport.scrollTop
        : undefined;
    const visit = { parent: activeThreadId, child, name, scrollTop };
    childVisits.current.set(child, visit);
    let opened = false;
    try {
      opened = await onActivate(child, { reportError: false });
      return opened;
    } finally {
      if (!opened && childVisits.current.get(child) === visit) {
        if (previous) childVisits.current.set(child, previous);
        else childVisits.current.delete(child);
      }
    }
  }

  const externalPane = useRef<HTMLDivElement>(null);
  const returningExternal = useRef<typeof visit>(undefined);
  useLayoutEffect(() => {
    if (external) {
      externalPane.current?.focus({ preventScroll: true });
      return;
    }
    const previous = returningExternal.current;
    returningExternal.current = undefined;
    if (!previous || previous.route !== summaryRoute) return;
    const viewport = visibleTranscript();
    if (viewport && previous.scrollTop !== undefined) viewport.scrollTop = previous.scrollTop;
    const target = previous.opener.isConnected ? previous.opener : summaryTrigger.current;
    target?.focus({ preventScroll: true });
  }, [external, summaryRoute]);

  function returnFromExternal() {
    returningExternal.current = external;
    setVisit(undefined);
  }

  function openExternal(task: ExternalTaskRoute, opener: HTMLButtonElement) {
    if (
      projectless ||
      projectSelectionPending ||
      navigationLock ||
      task.scope.workspacePath !== workspace.path ||
      task.scope.parentThreadId !== activeThreadId
    )
      return;
    const view = visibleTranscript();
    const scrollTop =
      view && view.scrollHeight - view.clientHeight - view.scrollTop > 1
        ? view.scrollTop
        : undefined;
    setVisit({ route: summaryRoute, task, opener, scrollTop });
  }

  function restoreParentReadingPosition(row: HTMLElement, child: string) {
    const top = childVisits.current.get(child)?.scrollTop;
    if (top === undefined) return;
    // The row only mounts after the parent's reconciled history arrives. Run
    // after the transcript's layout effects so its initial tail does not win.
    requestAnimationFrame(() => {
      if (!row.isConnected || row.closest("[hidden]")) return;
      const viewport = visibleTranscript();
      if (viewport?.clientHeight) viewport.scrollTop = top;
    });
  }

  useLayoutEffect(() => {
    returnTarget.current = null;
    restoreFocus.current = false;
    return () => childVisits.current.clear();
  }, [workspace.path]);
  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false;
      (returnTarget.current?.isConnected && !returnTarget.current.closest("[hidden], [inert]")
        ? returnTarget.current
        : returnTarget.current?.classList.contains("thread-summary-trigger")
          ? summaryTrigger.current
          : (trigger.current ?? mainPane.current?.closest<HTMLElement>("main"))
      )?.focus({
        preventScroll: true,
      });
    }
  }, [open]);
  useLayoutEffect(() => {
    const pane = mainPane.current;
    if (!mainChatReveal || !pane || mainChatReveal.side) return;
    if (expanded) {
      if (changesActive || layout.initialFull) setOpen(false);
      else setLayout((current) => ({ ...current, full: false }));
      return;
    }
    if (open && pane.getClientRects().length === 0) {
      // The narrow container query still gives tools the whole surface. Hide, don't unmount.
      setOpen(false);
      return;
    }
    if (busy || mainChatReveal.target) return;
    const composer = pane.querySelector<HTMLTextAreaElement>(".composer textarea:enabled");
    if (composer?.getClientRects().length) {
      composer.focus();
      mainChatReveal.finish();
    }
  }, [
    busy,
    changesActive,
    expanded,
    layout.initialFull,
    mainChatReveal,
    open,
    selectionVersion,
    workspace.path,
  ]);
  const openTools = useCallback(
    (request?: ProjectToolRequest, opener?: HTMLElement | null) => {
      mainChatReveal?.finish();
      returnTarget.current = opener ?? null;
      captureReadingPosition(returnTarget.current);
      // Opening the sidebar itself should never replace a blank conversation.
      if (!open) {
        const full = Boolean(request && request.tool !== "changes" && newChatFullView);
        setLayout((current) => ({ ...current, initialFull: full, full }));
      }
      if (request) setToolRequest(request);
      setOpen(true);
    },
    [captureReadingPosition, mainChatReveal, newChatFullView, open],
  );
  useLayoutEffect(() => {
    const side = mainChatReveal?.side;
    if (!side || busy || projectSelectionPending) return;
    if (projectless || side.path !== workspace.path || activeThreadId !== side.parent) {
      mainChatReveal.finish(false);
      return;
    }
    openTools({
      tool: "sidechat",
      parentThreadId: side.parent,
      thread: { id: side.id, title: summaryLabels.sideChat },
    });
  }, [
    mainChatReveal,
    busy,
    projectSelectionPending,
    projectless,
    workspace.path,
    activeThreadId,
    openTools,
  ]);
  const openToolsFromChat = useCallback(
    (request: ProjectToolRequest) => {
      const focused = document.activeElement;
      openTools(
        request,
        focused instanceof HTMLElement && mainPane.current?.contains(focused) ? focused : null,
      );
    },
    [openTools],
  );
  useLayoutEffect(() => {
    if (projectSelectionPending) return;
    return registerSkillFilePane({
      workspacePath: workspace.path,
      projectless,
      open: (file: SkillFile, opener) =>
        openTools(
          { tool: "skill-file", file },
          opener && mainPane.current?.contains(opener) ? opener : undefined,
        ),
    });
  }, [openTools, projectless, projectSelectionPending, workspace.path]);
  const openTerminal = useCallback(() => {
    if (!projectless && !projectSelectionPending) openToolsFromChat({ tool: "terminal" });
  }, [openToolsFromChat, projectless, projectSelectionPending]);
  useLayoutEffect(() => {
    function openBrowser(event: Event) {
      if (
        projectSelectionPending ||
        !mainPane.current ||
        mainPane.current.closest("[hidden], [inert]") ||
        !mainPane.current.getClientRects().length
      )
        return;
      const { url, remember } = (event as CustomEvent<{ url: string; remember: boolean }>).detail;
      event.preventDefault();
      openToolsFromChat({ tool: "browser", url, remember });
    }
    window.addEventListener("codexbun-open-browser", openBrowser);
    return () => window.removeEventListener("codexbun-open-browser", openBrowser);
  }, [openToolsFromChat, projectSelectionPending]);
  const fileDestination = useFileDestination().value;
  const [editorError, setEditorError] = useState<{ workspacePath: string; message: string }>();
  const openProjectFile = useCallback(
    (path: string, line?: number, endLine?: number) => {
      setEditorError(undefined);
      if (fileDestination === "preview" || initialDocumentRange(path)) {
        openToolsFromChat({ tool: "files", path, line, endLine });
        return;
      }
      void getDesktopRpc()
        .then((rpc) =>
          rpc.request.openProjectFileInEditor({
            workspacePath: workspace.path,
            relativePath: path,
          }),
        )
        .catch((error: unknown) =>
          setEditorError({
            workspacePath: workspace.path,
            message: error instanceof Error ? error.message : "无法打开项目文件。",
          }),
        );
    },
    [openToolsFromChat, fileDestination, workspace.path],
  );
  function openTurnReview(opener: HTMLButtonElement) {
    setTurnReviewRoute(summaryRoute);
    openTools({ tool: "turn-review", route: summaryRoute }, opener);
  }
  const askInSideChat = useCallback(
    (quote: string) => {
      if (activeThreadId)
        openToolsFromChat({ tool: "sidechat", parentThreadId: activeThreadId, quote });
    },
    [activeThreadId, openToolsFromChat],
  );
  const slashActions: ComposerSlashAction[] = [];
  if (!projectless && !projectSelectionPending) {
    slashActions.push({
      id: "side",
      command: "side",
      title: tools.sidechat,
      onSelect: () =>
        openToolsFromChat({ tool: "sidechat", parentThreadId: activeThreadId ?? undefined }),
    });
  }
  if (onOpenUsage) {
    slashActions.push({
      id: "usage",
      command: "usage",
      title: "用量统计",
      description: "查看本机记录的 Token 用量",
      executeOnSubmit: true,
      onSelect: onOpenUsage,
    });
  }
  slashActions.push({
    id: "status",
    command: "status",
    title: "会话状态",
    description: "查看当前会话信息",
    standalone: true,
    executeOnSubmit: true,
    onSelect: () => setStatusRoute(summaryRoute),
  });
  function closeStatus() {
    setStatusRoute(undefined);
    const editor = mainPane.current?.querySelector<HTMLTextAreaElement>(
      ".composer textarea:enabled",
    );
    if (editor && !editor.closest("[hidden], [inert]")) editor.focus({ preventScroll: true });
  }
  function closeSummary() {
    setSummaryMode("closed");
    summaryTrigger.current?.focus({ preventScroll: true });
  }
  function close() {
    mainChatReveal?.finish();
    captureReadingPosition(returnTarget.current);
    restoreFocus.current = true;
    if (!layout.initialFull) setLayout((current) => ({ ...current, full: false }));
    setChangesFullView(false);
    setSummaryCoveredByChanges(undefined);
    if (projectless && toolRequest?.tool === "skill-file") setToolRequest(undefined);
    setOpen(false);
  }
  useLayoutEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (
        !projectless &&
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        event.code === "Backquote" &&
        !event.repeat &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        !projectSelectionPending &&
        !mainPane.current?.closest("[inert], [hidden]") &&
        !document.querySelector("dialog[open]") &&
        !(event.target instanceof Element && event.target.closest(".xterm"))
      ) {
        event.preventDefault();
        openTerminal();
        return;
      }
      if (
        !event.ctrlKey ||
        !event.shiftKey ||
        event.altKey ||
        event.metaKey ||
        !(event.key.toLowerCase() === "b" || (open && event.key.toLowerCase() === "f")) ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        mainPane.current?.closest("[inert], [hidden]") ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      if (event.key.toLowerCase() === "f") {
        mainChatReveal?.finish();
        toggleFullView();
      } else if (open) close();
      else openTools();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });
  const surface = useRef<HTMLDivElement>(null);
  const summaryButton = hasThread && (
    <ThreadSummaryTrigger
      id={summaryId}
      label={auxiliary ? "主对话摘要" : "摘要"}
      open={summaryVisible}
      buttonRef={summaryTrigger}
      onToggle={() => {
        setSummaryCoveredByChanges(undefined);
        setSummaryMode(summaryVisible ? "closed" : "open");
      }}
    />
  );
  return (
    <main id="home" className="home-with-chat" tabIndex={-1}>
      <div className="project-surfaces" data-tools-open={open} data-tools-expanded={expanded}>
        <div
          ref={mainPane}
          hidden={!!external}
          inert={!!external}
          className="project-main-pane"
          id="main-chat-pane"
        >
          <header className="project-bar">
            {childParent && activeThreadId ? (
              <AgentAvatar id={activeThreadId} />
            ) : (
              <ToolIcon name="files" />
            )}
            <h1
              className="workspace-title"
              dir="auto"
              title={
                childParent
                  ? (activeThreadId ?? undefined)
                  : projectless
                    ? "不在项目中工作"
                    : workspace.path
              }
            >
              {childParent && activeThreadId
                ? `子会话 · ${activeChild?.name || activeThreadId.slice(-8)}`
                : projectless
                  ? "本地聊天"
                  : workspace.name}
            </h1>
            <div className="project-bar-actions">
              {childParent && (
                <button
                  type="button"
                  className="project-tools-toggle"
                  disabled={busy || projectSelectionPending || Boolean(navigationLock)}
                  onClick={() => void onActivate(childParent, { reportError: true })}
                >
                  <ParentBackIcon label="返回父会话" />
                </button>
              )}
              {threadActions}
              <div className="main-summary-anchor">{summaryButton}</div>
              {!projectless && !hasThread && (
                <button
                  type="button"
                  className="project-changes-toggle"
                  aria-label="查看 Git 更改"
                  aria-controls="project-tools-panel"
                  aria-expanded={open && changesActive}
                  data-hover-tag="更改"
                  disabled={projectSelectionPending}
                  onClick={(event) => openTools({ tool: "changes" }, event.currentTarget)}
                >
                  <ToolIcon name="changes" />
                </button>
              )}
              <button
                ref={trigger}
                type="button"
                className="project-tools-toggle"
                aria-label={open ? "隐藏标签页" : "显示标签页"}
                aria-expanded={open}
                aria-controls={
                  open || !projectless || hasTurnReview ? "project-tools-panel" : undefined
                }
                aria-keyshortcuts="Control+Shift+B"
                data-hover-tag={open ? "隐藏标签页" : "显示标签页"}
                data-hover-key="Ctrl+Shift+B"
                onClick={() => (open ? close() : openTools())}
              >
                <ToolIcon name="tools" />
              </button>
            </div>
          </header>
          {notice}
          {editorError?.workspacePath === workspace.path && (
            <Notification type="error" onClose={() => setEditorError(undefined)}>
              {editorError.message}
            </Notification>
          )}
          {preparation && !projectless && (
            <LocalPreparationPanel
              workspacePath={workspace.path}
              preparation={preparation}
              blocked={Boolean(preparationBlocked)}
              onOpenTerminal={openTerminal}
            />
          )}
          {statusOpen && !activeThreadId && (
            <ThreadStatusDialog
              workspacePath={workspace.path}
              threadId={null}
              onClose={closeStatus}
            />
          )}
          <AskInSideChat.Provider
            value={
              !projectless && !projectSelectionPending && activeThreadId ? askInSideChat : undefined
            }
          >
            {children(
              activeThreadId
                ? (turns, onAddSource) => {
                    return (
                      <>
                        {statusOpen && (
                          <ThreadStatusDialog
                            workspacePath={workspace.path}
                            threadId={activeThreadId}
                            contextUsage={
                              turns.findLast((turn) => turn.threadId === activeThreadId)
                                ?.contextUsage
                            }
                            model={
                              turns.findLast(
                                (turn) => turn.threadId === activeThreadId && turn.modelDisplay,
                              )?.modelDisplay
                            }
                            onClose={closeStatus}
                          />
                        )}
                        <div
                          ref={surface}
                          id={summaryId}
                          className="thread-summary-surface"
                          data-open={summaryVisible}
                          inert={!summaryVisible}
                          aria-hidden={!summaryVisible}
                          hidden={!summaryVisible && !keepSummary}
                        >
                          {(summaryVisible || summaryCovered || keepSummary) && (
                            <ThreadSummary
                              key={summaryRoute}
                              repository={repository}
                              visible={summaryVisible && !expanded && !external}
                              turns={turns}
                              onAddSource={onAddSource}
                              threadId={activeThreadId}
                              isChildThread={Boolean(childParent)}
                              workspace={workspace}
                              onOpenSideChat={
                                !projectless && !projectSelectionPending
                                  ? (thread, opener) =>
                                      openTools(
                                        {
                                          tool: "sidechat",
                                          parentThreadId: activeThreadId,
                                          thread,
                                        },
                                        opener,
                                      )
                                  : undefined
                              }
                              onOpenExternalTask={
                                !projectless && !projectSelectionPending && !childParent
                                  ? openExternal
                                  : undefined
                              }
                              onOpenChild={projectless ? undefined : openChild}
                              childNavigationBlocked={busy || projectSelectionPending}
                              restoreChildFocus={
                                summaryVisible && returningChild?.version === selectionVersion
                                  ? returningChild.id
                                  : undefined
                              }
                              onRestoreChildFocus={restoreParentReadingPosition}
                              onOpenChanges={() => {
                                setSummaryMode("open");
                                setSummaryCoveredByChanges(summaryRoute);
                                openTools({ tool: "changes" }, summaryTrigger.current);
                              }}
                              onEscape={closeSummary}
                            />
                          )}
                        </div>
                      </>
                    );
                  }
                : undefined,
              projectless ? undefined : openProjectFile,
              slashActions,
              setReviewVisible,
              undefined,
              {
                panelOpen: open,
                visible: hasTurnReview && reviewTabVisible,
                mount: hasTurnReview ? turnReviewMount : null,
                open: openTurnReview,
                close,
              },
              onReadChildRoute,
            )}
          </AskInSideChat.Provider>
        </div>
        {external && (
          <div ref={externalPane} className="project-main-pane" data-main-external="" tabIndex={-1}>
            <ExternalTaskPanel
              main
              task={external.task}
              active={!expanded}
              blocked={projectSelectionPending || Boolean(navigationLock)}
              onReturn={returnFromExternal}
              onUseAnswer={
                onUseExternalAnswer &&
                ((text) => {
                  const { scope } = external.task;
                  if (
                    expanded ||
                    projectSelectionPending ||
                    navigationLock ||
                    scope.workspacePath !== workspace.path ||
                    scope.parentThreadId !== activeThreadId ||
                    !onUseExternalAnswer(scope, text)
                  )
                    return false;
                  returnFromExternal();
                  return true;
                })
              }
            />
          </div>
        )}
        {(!projectless || hasTurnReview || open) && (
          <ProjectTools
            parentThreadId={activeThreadId ?? undefined}
            onChangesActive={onChangesActive}
            sideDrafts={sideDrafts}
            key={workspace.path}
            workspace={workspace}
            projectSelectionPending={projectSelectionPending}
            onProjectNavigationLock={onProjectNavigationLock}
            projectNavigationBlocked={busy || Boolean(navigationLock)}
            onOpenRegisteredWorktree={onOpenRegisteredWorktree}
            visible={open}
            expanded={expanded}
            request={toolRequest}
            turnReview={
              hasTurnReview
                ? {
                    route: summaryRoute,
                    mount: setTurnReviewMount,
                    setVisible: setReviewTabVisible,
                    close(lastTab) {
                      setTurnReviewRoute(undefined);
                      if (lastTab) close();
                    },
                  }
                : undefined
            }
            onToggleExpanded={() => {
              mainChatReveal?.finish();
              toggleFullView();
            }}
            onClose={close}
          />
        )}
      </div>
    </main>
  );
}
