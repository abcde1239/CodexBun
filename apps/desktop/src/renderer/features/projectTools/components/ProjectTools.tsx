import { menuLabels } from "@renderer/interactions/contextMenu/locale";
import type { ContextActionMenuAnchor } from "@renderer/features/app/components/menus/ContextActionMenu";
import { Notification } from "@renderer/features/app/components/Notification";
import { messages } from "../locale";
import { useCallback, useId, useLayoutEffect, useRef, useState } from "react";
import { GitWorktreePanel } from "@renderer/features/git/components/GitWorktreePanel";
import type { OpenRegisteredWorktree } from "@renderer/features/git/components/RegisteredGitWorktreeNavigator";
import {
  useProjectWorkProfile,
  profileValues,
} from "@renderer/features/settings/preferences/projectWorkProfile";
import { useGitDiffPreloadPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import {
  ProjectFilesPanel,
  ProjectFilePreview,
  ProjectMarkdownFilePreview,
} from "@renderer/features/files/components/ProjectFilesPanel";
import {
  forgetSideChat,
  SideChatPanel,
} from "@renderer/features/sidechat/components/SideChatPanel";
import { ProjectTerminalPanel } from "@renderer/features/terminal/components/ProjectTerminalPanel";
import { createRequestId } from "@renderer/services/conversations/requestId";
import { ToolIcon } from "./ToolIcon";
import { ToolLauncher } from "./ToolLauncher";
import { BrowserPanel } from "./BrowserPanel";
import { useProjectBrowserTabs } from "../hooks/useProjectBrowserTabs";
import { BrowserTabRename } from "./BrowserTabMenu";
import { ContextActionMenu } from "@renderer/features/app/components/menus/ContextActionMenu";
import { parseBrowserAddress } from "@shared/computer/browserTab";
import { ToolsDivider } from "./ToolsDivider";
import {
  TabStrip,
  tools,
  isBlankTab,
  isBrowserTab,
  isFileTab,
  isSideChatTab,
  type SideChatTab,
  type ToolTab,
  type Tool,
} from "./TabStrip";
import type { Workspace } from "@shared/workspace/workspace";
import type { SkillFile } from "../skillFileNavigation";
import type { ExternalTaskRoute } from "@renderer/features/externalAgents/ExternalChildren";
import { ExternalTaskPanel } from "@renderer/features/sidechat/components/ExternalTaskPanel";
import "./project-tools.css";

export type ProjectToolRequest =
  | { tool: "browser"; url: string; remember: boolean }
  | { tool: "changes" | "terminal" }
  | { tool: "sidechat"; parentThreadId?: string; thread?: never; quote?: string }
  | { tool: "sidechat"; parentThreadId: string; thread: { id: string; title: string } }
  | { tool: "files"; path: string; line?: number; endLine?: number }
  | { tool: "skill-file"; file: SkillFile }
  | { tool: "turn-review"; route: string }
  | { tool: "a2a-task"; task: ExternalTaskRoute };

type SideChatRoute = {
  quote?: string;
  parentThreadId?: string;
  // Hydration input is fixed at creation; a live tab reports its bound identity separately.
  attachedThreadId?: string;
  threadId?: string;
  label: string;
  externalTask?: ExternalTaskRoute;
  externalTaskActivation?: number;
};

type SkillTab = `file:skill:${string}`;
type BlankTab = `blank-${number}`;
const externalTaskTabPrefix = "sidechat:a2a:";
const isConversationTab = (tab: ToolTab): tab is SideChatTab =>
  isSideChatTab(tab) && !tab.startsWith(externalTaskTabPrefix);
const projectPanels = ["changes", "terminal", "files", "turn-review"] as const;

function isSkillTab(tab: ToolTab | null): tab is SkillTab {
  return tab?.startsWith("file:skill:") === true;
}

type Props = {
  parentThreadId?: string;
  onChangesActive?: (active: boolean) => void;
  workspace: Workspace;
  sideDrafts?: Map<string, string>;
  visible: boolean;
  onClose: () => void;
  expanded?: boolean;
  request?: ProjectToolRequest;
  turnReview?: {
    route: string;
    setVisible: (visible: boolean) => void;
    mount: (target: HTMLDivElement | null) => void;
    close: (lastTab: boolean) => void;
  };
  onToggleExpanded?: () => void;
  projectSelectionPending?: boolean;
  onProjectNavigationLock?: (reason: string) => void;
  projectNavigationBlocked?: boolean;
  onOpenRegisteredWorktree?: OpenRegisteredWorktree;
};
export function ProjectTools(props: Props) {
  return <WorkspaceTools key={props.workspace.path} {...props} />;
}
function WorkspaceTools({
  parentThreadId,
  onChangesActive,
  workspace,
  sideDrafts,
  visible,
  onClose,
  expanded = false,
  request,
  turnReview,
  onToggleExpanded,
  projectSelectionPending,
  onProjectNavigationLock,
  projectNavigationBlocked,
  onOpenRegisteredWorktree,
}: Props) {
  const id = useId();
  const expandButton = useRef<HTMLButtonElement>(null);
  const [opened, setTabs] = useState<ToolTab[]>([]);
  const blankSequence = useRef(0);
  const [selected, setActive] = useState<ToolTab | null>(null);
  const [focusSearch, setFocusSearch] = useState<BlankTab | null>(null);
  const tabs = turnReview ? opened : opened.filter((tool) => tool !== "turn-review");
  const active = selected && tabs.includes(selected) ? selected : (tabs.at(-1) ?? null);
  const changesActive = active === "changes";
  useLayoutEffect(() => onChangesActive?.(changesActive), [changesActive, onChangesActive]);
  const projectless = workspace.kind === "projectless";
  const setReviewVisible = turnReview?.setVisible;
  useLayoutEffect(() => {
    setReviewVisible?.(visible && active === "turn-review");
  }, [visible, active, setReviewVisible]);
  const sideChatSequence = useRef(0);
  const [sideChats, setSideChats] = useState(() => new Map<SideChatTab, SideChatRoute>());
  const [lastSideChat, setLastSideChat] = useState<SideChatTab>();
  const bindSideChat = useCallback((tab: SideChatTab, threadId?: string) => {
    setSideChats((routes) => {
      const route = routes.get(tab);
      if (!route || route.externalTask) return routes;
      if (threadId === undefined) {
        if (!route.attachedThreadId && !route.threadId) return routes;
        return new Map(routes).set(tab, {
          parentThreadId: route.parentThreadId,
          label: tools.sidechat,
        });
      }
      return route.threadId === threadId
        ? routes
        : new Map(routes).set(tab, { ...route, threadId });
    });
  }, []);
  const sideChatLocks = useRef(new Map<SideChatTab, string>());
  const [busySideChats, setBusySideChats] = useState<ReadonlySet<SideChatTab>>(() => new Set());
  const reportSideChatLock = useCallback(
    (tab: SideChatTab, reason: string, busy: boolean) => {
      if (reason) sideChatLocks.current.set(tab, reason);
      else sideChatLocks.current.delete(tab);
      setBusySideChats((current) => {
        if (current.has(tab) === busy) return current;
        const next = new Set(current);
        if (busy) next.add(tab);
        else next.delete(tab);
        return next;
      });
      onProjectNavigationLock?.(sideChatLocks.current.values().next().value ?? "");
    },
    [onProjectNavigationLock],
  );
  const [terminalDirectory, setTerminalDirectory] = useState<string>();
  const [sources, setSources] = useState<string[]>([]);
  const [skillFiles, setSkillFiles] = useState<Partial<Record<SkillTab, SkillFile>>>({});
  const [fileLines, setFileLines] = useState<
    Partial<Record<ToolTab, { line?: number; endLine?: number; revision: number }>>
  >({});

  const [changesVisited, setChangesVisited] = useState(false);
  const { enabled: globalPreload } = useGitDiffPreloadPreference();
  const { landing, preload } = profileValues(useProjectWorkProfile(workspace.path));
  const preloadGit = preload === "inherit" ? globalPreload : preload === "on";
  const initialToolConsumed = useRef(false);
  const rememberFileRead = useCallback((path: string, available: boolean) => {
    setSources((list) => {
      if (!available) return list.includes(path) ? list.filter((entry) => entry !== path) : list;
      if (list[0] === path) return list;
      return [path, ...list.filter((entry) => entry !== path)].slice(0, 8);
    });
  }, []);
  const select = useCallback((tool: ToolTab) => {
    setActive(tool);
    setFocusSearch(null);
    if (isConversationTab(tool)) setLastSideChat(tool);
  }, []);
  const openTab = useCallback(
    (tab: ToolTab, replaceBlank?: BlankTab, after?: ToolTab) => {
      setTabs((list) => {
        if (replaceBlank && list.includes(replaceBlank)) {
          return list.includes(tab)
            ? list.filter((id) => id !== replaceBlank)
            : list.map((id) => (id === replaceBlank ? tab : id));
        }
        if (list.includes(tab)) return list;
        const index = after ? list.indexOf(after) : -1;
        return index < 0 ? [...list, tab] : list.toSpliced(index + 1, 0, tab);
      });
      select(tab);
    },
    [select],
  );
  const openSideChat = useCallback(
    (
      parent: string | undefined,
      replaceBlank?: BlankTab,
      thread?: { id: string; title: string },
      quote?: string,
    ) => {
      if (projectless || projectSelectionPending) return;
      const sideTabs = opened.filter(isConversationTab);
      let existing: SideChatTab | undefined;
      if (thread) existing = sideTabs.find((tab) => sideChats.get(tab)?.threadId === thread.id);
      else if (!replaceBlank && !quote) {
        const owner = lastSideChat && sideChats.get(lastSideChat);
        existing =
          owner && !owner.externalTask && owner.parentThreadId === parent
            ? lastSideChat
            : sideTabs.findLast((tab) => sideChats.get(tab)?.parentThreadId === parent);
      }
      if (existing) {
        const tab = existing;
        if (thread) {
          setSideChats((routes) => {
            const route = routes.get(tab);
            if (!route || route.label === thread.title) return routes;
            return new Map(routes).set(tab, { ...route, label: thread.title });
          });
        }
        openTab(tab, replaceBlank);
        return;
      }
      const tab: SideChatTab = `sidechat:${createRequestId()}`;
      let label = thread?.title ?? tools.sidechat;
      if (!thread && ++sideChatSequence.current > 1) label += ` ${sideChatSequence.current}`;
      setSideChats((routes) =>
        new Map(routes).set(tab, {
          parentThreadId: parent,
          quote,
          attachedThreadId: thread?.id,
          threadId: thread?.id,
          label,
        }),
      );
      openTab(tab, replaceBlank);
    },
    [lastSideChat, openTab, opened, projectSelectionPending, projectless, sideChats],
  );
  const openExternalTask = useCallback(
    (task: ExternalTaskRoute) => {
      if (
        projectless ||
        projectSelectionPending ||
        task.scope.workspacePath !== workspace.path ||
        task.scope.parentThreadId !== parentThreadId
      )
        return;
      const tab: SideChatTab = `${externalTaskTabPrefix}${encodeURIComponent(
        JSON.stringify([task.scope.workspacePath, task.scope.parentThreadId, task.delegationId]),
      )}`;
      const label = `A2A · ${task.name}`;
      // An explicit open resets this tab to its routed record; tab-bar selection does not.
      setSideChats((routes) =>
        new Map(routes).set(tab, {
          externalTask: task,
          externalTaskActivation: (routes.get(tab)?.externalTaskActivation ?? 0) + 1,
          label,
        }),
      );
      openTab(tab);
    },
    [openTab, parentThreadId, projectSelectionPending, projectless, workspace.path],
  );
  const open = useCallback(
    (tool: Tool, replaceBlank?: BlankTab) => {
      if ((projectless || projectSelectionPending) && tool !== "turn-review") return;
      if (tool === "sidechat") {
        openSideChat(parentThreadId, replaceBlank);
        return;
      }
      if (tool === "changes") setChangesVisited(true);
      openTab(tool, replaceBlank);
    },
    [openSideChat, openTab, parentThreadId, projectSelectionPending, projectless],
  );
  const showChanges = useCallback(() => open("changes"), [open]);
  const openFile = useCallback(
    (path: string, replaceBlank?: BlankTab, line?: number, endLine?: number) => {
      if (projectless || projectSelectionPending) return;
      const tab = `file:${encodeURIComponent(path)}` as const;
      setFileLines((lines) => ({
        ...lines,
        [tab]: { line, endLine, revision: (lines[tab]?.revision ?? 0) + 1 },
      }));
      openTab(tab, replaceBlank);
    },
    [openTab, projectless, projectSelectionPending],
  );

  const handledRequest = useRef<ProjectToolRequest | undefined>(undefined);
  const newBlank = useCallback(
    (after?: ToolTab) => {
      const tab = `blank-${++blankSequence.current}` as const;
      openTab(tab, undefined, after);
      setFocusSearch(tab);
    },
    [openTab],
  );
  const {
    browsers,
    renameBrowser,
    setRenameBrowser,
    browserFeedback,
    openBrowser,
    updateBrowser,
    browserMenuItems,
    forgetBrowser,
  } = useProjectBrowserTabs({ visible, openTab, newBlank });
  const [tabMenu, setTabMenu] = useState<{ tab: ToolTab; anchor: ContextActionMenuAnchor }>();
  const dismissTabMenu = useCallback(() => setTabMenu(undefined), []);
  useLayoutEffect(() => {
    if (!visible) dismissTabMenu();
  }, [visible, dismissTabMenu]);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (!visible) wasOpen.current = false;
    if (
      request &&
      request !== handledRequest.current &&
      (request.tool === "turn-review"
        ? request.route === turnReview?.route
        : !projectSelectionPending)
    ) {
      handledRequest.current = request;
      if (visible) wasOpen.current = true;
      initialToolConsumed.current = true;
      if (request.tool === "files") {
        if (!projectless) openFile(request.path, undefined, request.line, request.endLine);
        else if (visible && !active) newBlank();
      } else if (request.tool === "skill-file") {
        const tab: SkillTab = `file:skill:${encodeURIComponent(request.file.handle)}`;
        setSkillFiles((files) => ({ ...files, [tab]: request.file }));
        openTab(tab);
      } else if (request.tool === "browser") openBrowser(request.url, request.remember);
      else if (request.tool === "sidechat")
        openSideChat(
          request.parentThreadId,
          undefined,
          request.thread,
          request.thread ? undefined : request.quote,
        );
      else if (request.tool === "a2a-task") openExternalTask(request.task);
      else open(request.tool);
      return;
    }
    if (!visible || projectSelectionPending) return;
    if (wasOpen.current) {
      if (!active && selected === "turn-review" && !turnReview) onClose();
      return;
    }
    wasOpen.current = true;
    if (active) return;
    if (!initialToolConsumed.current && !projectless && landing !== "picker") open(landing);
    else newBlank();
    initialToolConsumed.current = true;
  }, [
    active,
    selected,
    visible,
    projectSelectionPending,
    landing,
    open,
    projectless,
    newBlank,
    request,
    openFile,
    openBrowser,
    openSideChat,
    openExternalTask,
    openTab,
    turnReview,
    onClose,
  ]);

  function canCloseTab(tool: ToolTab) {
    return !isSideChatTab(tool) || !busySideChats.has(tool);
  }
  function quickClose(tool: ToolTab) {
    if (isSideChatTab(tool) && sideChatLocks.current.has(tool)) return;
    closeTab(tool);
  }
  function closeTab(tool: ToolTab) {
    if (!canCloseTab(tool)) return;
    const index = tabs.indexOf(tool);
    const next = tabs.filter((t) => t !== tool);
    setTabs(next);
    if (isBrowserTab(tool)) forgetBrowser(tool);
    if (isSkillTab(tool)) {
      setSkillFiles((files) => {
        const next = { ...files };
        delete next[tool];
        return next;
      });
    } else if (isFileTab(tool))
      setFileLines((lines) => {
        const next = { ...lines };
        delete next[tool];
        return next;
      });
    if (tool === "terminal") setTerminalDirectory(undefined);
    if (isSideChatTab(tool)) {
      if (!sideChats.get(tool)?.externalTask)
        forgetSideChat(workspace.path, tool.slice("sidechat:".length), sideDrafts);
      setSideChats((routes) => {
        const next = new Map(routes);
        next.delete(tool);
        return next;
      });
      if (tool === lastSideChat) setLastSideChat(next.findLast(isConversationTab));
    }
    if (tool === active) {
      const neighbor = next[index] ?? next[index - 1];
      if (neighbor) select(neighbor);
      else setActive(null);
    }
    if (tool === "turn-review") turnReview?.close(!next.length);
    else if (!next.length) onClose();
  }
  const expandLabel = expanded ? messages.exitFullView : messages.enterFullView;
  const closeLabel = changesActive && expanded ? messages.returnToChat : messages.closeRightSidebar;
  function launcher(tab: BlankTab) {
    return (
      <ToolLauncher
        workspacePath={projectless ? undefined : workspace.path}
        pending={projectSelectionPending}
        visible={visible && active === tab}
        focusSearch={focusSearch === tab}
        suggested={sources}
        onOpenBrowser={(url, remember) => openBrowser(url, remember, tab)}
        onOpenTool={(tool) => open(tool, tab)}
        onOpenFile={(path) => openFile(path, tab)}
      />
    );
  }
  const toolsPanel = (
    <aside
      id="project-tools-panel"
      inert={!visible}
      hidden={!visible}
      className="project-tools"
      aria-label={messages.projectTools}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          !e.defaultPrevented &&
          !e.nativeEvent.isComposing &&
          !(e.target instanceof Element && e.target.closest(".xterm, dialog[open]"))
        ) {
          e.preventDefault();
          if (isBlankTab(active)) closeTab(active);
          else onClose();
        }
      }}
    >
      <header className="tools-heading">
        {active && (
          <TabStrip
            tabs={tabs}
            active={active}
            visible={visible}
            id={id}
            terminalPath={terminalDirectory ?? workspace.path}
            focusRequest={
              request?.tool === "terminal" ||
              request?.tool === "skill-file" ||
              request?.tool === "changes" ||
              (request?.tool === "sidechat" && request.thread)
                ? request
                : undefined
            }
            sideChatLabel={(tab) => sideChats.get(tab)?.label ?? tools.sidechat}
            browserLabel={(tab) => {
              const browser = browsers[tab];
              return browser?.name || parseBrowserAddress(browser?.url)?.host;
            }}
            onTabMenu={(tab, anchor) => setTabMenu({ tab, anchor })}
            onQuickClose={quickClose}
            fileLabel={(tab) => {
              const file = isSkillTab(tab) ? skillFiles[tab] : undefined;
              return file ? `${file.name} · SKILL.md` : undefined;
            }}
            onSelect={select}
            canClose={canCloseTab}
            onClose={closeTab}
          />
        )}
        <button
          type="button"
          className="tools-add"
          aria-label={messages.newBlankTab}
          data-hover-tag={messages.newBlankTab}
          onClick={() => newBlank()}
        >
          <ToolIcon name="add" />
        </button>
        <span aria-hidden="true" className="tools-heading-space" />
        {onToggleExpanded && (
          <button
            type="button"
            className="tools-expand"
            ref={expandButton}
            onClick={onToggleExpanded}
            aria-label={expandLabel}
            data-hover-tag={expandLabel}
            aria-keyshortcuts="Control+Shift+F"
            data-hover-key="Ctrl+Shift+F"
          >
            <ToolIcon name={expanded ? "restore" : "expand"} />
          </button>
        )}
        <button type="button" onClick={onClose} data-hover-tag={closeLabel} aria-label={closeLabel}>
          <ToolIcon name={changesActive && expanded ? "close" : "tools"} />
        </button>
      </header>
      <span className="chat-sr-only" role="status">
        {browserFeedback && "copied" in browserFeedback ? messages.urlCopied : null}
      </span>
      {browserFeedback && "error" in browserFeedback && (
        <Notification type="error">{browserFeedback.error}</Notification>
      )}
      {visible && tabMenu && tabs.includes(tabMenu.tab) && (
        <ContextActionMenu
          label={isBrowserTab(tabMenu.tab) ? messages.browserTabActions : menuLabels.tabs}
          key={tabMenu.tab}
          anchor={tabMenu.anchor}
          items={[
            ...(isBrowserTab(tabMenu.tab)
              ? browserMenuItems(tabMenu.tab, tabMenu.anchor)
              : [{ action: "add", label: messages.newTabRight, run: () => newBlank(tabMenu.tab) }]),
            {
              action: "remove",
              separator: true,
              label: menuLabels.close,
              blocked:
                isSideChatTab(tabMenu.tab) && sideChatLocks.current.has(tabMenu.tab)
                  ? menuLabels.locked
                  : undefined,
              run: () => quickClose(tabMenu.tab),
            },
          ]}
          onDismiss={dismissTabMenu}
        />
      )}
      {visible && renameBrowser && browsers[renameBrowser.tab] && (
        <BrowserTabRename
          name={browsers[renameBrowser.tab]?.name ?? ""}
          host={parseBrowserAddress(browsers[renameBrowser.tab]?.url)?.host ?? ""}
          onSave={(name) => updateBrowser(renameBrowser.tab, { name })}
          onDismiss={() => {
            setRenameBrowser(undefined);
            renameBrowser.anchor.button.focus({ preventScroll: true });
          }}
        />
      )}
      {tabs.filter(isBlankTab).map((tab) => (
        <div
          key={tab}
          role="tabpanel"
          id={`${id}-panel-${tab}`}
          aria-labelledby={`${id}-tab-${tab}`}
          hidden={active !== tab}
          inert={!visible || active !== tab}
          className="project-tool-body"
          data-tool-panel="blank"
        >
          {launcher(tab)}
        </div>
      ))}
      {tabs.filter(isBrowserTab).map((tab) => {
        const browser = browsers[tab];
        if (!browser) return null;
        return (
          <div
            key={tab}
            role="tabpanel"
            id={`${id}-panel-${tab}`}
            aria-labelledby={`${id}-tab-${tab}`}
            hidden={active !== tab}
            inert={!visible || active !== tab}
            className="project-tool-body"
            data-tool-panel="browser"
          >
            <BrowserPanel
              url={browser.initialUrl}
              remember={browser.remember}
              visible={visible && active === tab}
              onState={(state) => updateBrowser(tab, state)}
            />
          </div>
        );
      })}
      {tabs.filter(isFileTab).map((tab) => {
        const skill = isSkillTab(tab) ? skillFiles[tab] : undefined;
        const location = fileLines[tab];
        return (
          <div
            key={tab}
            role="tabpanel"
            id={`${id}-panel-${tab}`}
            aria-labelledby={`${id}-tab-${tab}`}
            className="project-tool-body"
            data-tool-panel="file"
            hidden={active !== tab}
            inert={!visible || active !== tab}
          >
            {skill ? (
              <ProjectMarkdownFilePreview name={skill.name} markdown={skill.markdown} />
            ) : (
              !isSkillTab(tab) && (
                <ProjectFilePreview
                  key={location?.revision}
                  workspacePath={workspace.path}
                  relativePath={decodeURIComponent(tab.slice(5))}
                  standalone
                  line={location?.line}
                  endLine={location?.endLine}
                  onRead={rememberFileRead}
                />
              )
            )}
          </div>
        );
      })}
      {tabs.filter(isSideChatTab).map((tab) => {
        const route = sideChats.get(tab);
        const task = route?.externalTask;
        return (
          <div
            key={tab}
            role="tabpanel"
            id={`${id}-panel-${tab}`}
            aria-labelledby={`${id}-tab-${tab}`}
            className="project-tool-body"
            data-tool-panel={task ? "a2a-task" : "sidechat"}
            hidden={active !== tab}
            inert={!visible || active !== tab}
          >
            {task ? (
              task.scope.parentThreadId === parentThreadId ? (
                <ExternalTaskPanel
                  key={route.externalTaskActivation}
                  task={task}
                  active={visible && active === tab}
                  blocked={projectSelectionPending}
                />
              ) : (
                <p role="status" className="a2a-task-unavailable">
                  请返回发起委派的会话查看任务。
                </p>
              )
            ) : (
              <SideChatTool
                tab={tab}
                active={visible && active === tab}
                workspacePath={workspace.path}
                drafts={sideDrafts}
                parentThreadId={route?.parentThreadId}
                initialQuote={route?.quote}
                attachedThreadId={route?.attachedThreadId}
                bindThread={bindSideChat}
                projectSelectionPending={projectSelectionPending}
                workspaceName={workspace.name}
                onOpenChanges={
                  !projectless && !projectSelectionPending ? () => open("changes") : undefined
                }
                reportLock={reportSideChatLock}
              />
            )}
          </div>
        );
      })}
      {projectPanels.map((tool) => {
        const opened = tabs.includes(tool);
        const panelVisible = opened && tool === active;
        const preload =
          !projectless && tool === "changes" && preloadGit && !projectSelectionPending;
        const warm = preload && !changesVisited;
        if (!opened && !warm) return null;
        return (
          <div
            key={tool}
            data-tool-panel={tool}
            role={opened ? "tabpanel" : undefined}
            id={`${id}-panel-${tool}`}
            aria-labelledby={opened ? `${id}-tab-${tool}` : undefined}
            className="project-tool-body"
            hidden={!panelVisible}
            inert={!visible || !panelVisible}
            ref={tool === "turn-review" ? turnReview?.mount : undefined}
          >
            {tool === "changes" && (
              <GitWorktreePanel
                workspacePath={workspace.path}
                onClose={onClose}
                onOpenTerminal={() => open("terminal")}
                preloadFirstDiff={preload}
                projectNavigationBlocked={projectNavigationBlocked || projectSelectionPending}
                onOpenRegisteredWorktree={onOpenRegisteredWorktree}
                visible={visible && panelVisible}
                embedded
              />
            )}
            {tool === "terminal" && (
              <ProjectTerminalPanel
                workspacePath={workspace.path}
                sourceDirectories={workspace.sourceDirectories}
                onSourceDirectoryChange={setTerminalDirectory}
                visible={visible && panelVisible}
              />
            )}
            {tool === "files" && (
              <ProjectFilesPanel
                name={workspace.name}
                workspacePath={workspace.path}
                onChanges={showChanges}
                onFileRead={rememberFileRead}
              />
            )}
          </div>
        );
      })}
    </aside>
  );
  return (
    <>
      {visible && !expanded && (
        <ToolsDivider
          onExpand={
            onToggleExpanded
              ? () => {
                  expandButton.current?.focus({ preventScroll: true });
                  onToggleExpanded();
                }
              : undefined
          }
        />
      )}
      {toolsPanel}
    </>
  );
}

function SideChatTool({
  tab,
  active,
  workspacePath,
  workspaceName,
  onOpenChanges,
  drafts,
  projectSelectionPending,
  parentThreadId,
  initialQuote,
  attachedThreadId,
  bindThread,
  reportLock,
}: {
  tab: SideChatTab;
  active: boolean;
  workspacePath: string;
  workspaceName: string;
  onOpenChanges?: () => void;
  drafts?: Map<string, string>;
  projectSelectionPending?: boolean;
  parentThreadId?: string;
  initialQuote?: string;
  attachedThreadId?: string;
  bindThread: (tab: SideChatTab, threadId?: string) => void;
  reportLock: (tab: SideChatTab, reason: string, busy: boolean) => void;
}) {
  const onProjectNavigationLock = useCallback(
    (reason: string, busy = Boolean(reason)) => reportLock(tab, reason, !!parentThreadId && busy),
    [parentThreadId, reportLock, tab],
  );
  const onThreadBound = useCallback(
    (id: string | undefined) => bindThread(tab, id),
    [bindThread, tab],
  );
  // Both panel reset signals clear the same tab binding during the contract transition.
  const binding = { onThreadBound, onThreadReset: () => onThreadBound(undefined) };
  return (
    <SideChatPanel
      conversationId={tab.slice("sidechat:".length)}
      parentThreadId={parentThreadId}
      initialQuote={initialQuote}
      attachedThreadId={attachedThreadId}
      {...binding}
      active={active}
      workspacePath={workspacePath}
      workspaceName={workspaceName}
      onOpenChanges={onOpenChanges}
      drafts={drafts}
      projectSelectionPending={projectSelectionPending}
      onProjectNavigationLock={onProjectNavigationLock}
    />
  );
}
