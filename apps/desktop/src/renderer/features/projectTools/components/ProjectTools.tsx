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
  type BrowserTab,
  isFileTab,
  isSideChatTab,
  type SideChatTab,
  type ToolTab,
  type Tool,
} from "./TabStrip";
import type { Workspace } from "@shared/workspace/workspace";
import type { SkillFile } from "../skillFileNavigation";
import "./project-tools.css";

export type ProjectToolRequest =
  | { tool: "browser"; url: string; remember: boolean }
  | { tool: "changes" | "sidechat" | "terminal" }
  | { tool: "files"; path: string; line?: number; endLine?: number }
  | { tool: "skill-file"; file: SkillFile }
  | { tool: "turn-review"; route: string };

type SkillTab = `file:skill:${string}`;
type BlankTab = `blank-${number}`;
const projectPanels = ["changes", "terminal", "files", "turn-review"] as const;

function isSkillTab(tab: ToolTab | null): tab is SkillTab {
  return tab?.startsWith("file:skill:") === true;
}

type Props = {
  onSideChatPresence?: (present: boolean) => void;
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
  onSideChatPresence,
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
  const [sideChatNames, setSideChatNames] = useState<Partial<Record<SideChatTab, string>>>({});
  const [lastSideChat, setLastSideChat] = useState<SideChatTab>();
  const hasSideChat = tabs.some(isSideChatTab);
  useLayoutEffect(() => onSideChatPresence?.(hasSideChat), [onSideChatPresence, hasSideChat]);
  const sideChatLocks = useRef(new Map<SideChatTab, string>());
  const reportSideChatLock = useCallback(
    (tab: SideChatTab, reason: string) => {
      if (reason) sideChatLocks.current.set(tab, reason);
      else sideChatLocks.current.delete(tab);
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
    if (isSideChatTab(tool)) setLastSideChat(tool);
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
  const open = useCallback(
    (tool: Tool, replaceBlank?: BlankTab) => {
      if ((projectless || projectSelectionPending) && tool !== "turn-review") return;
      if (tool === "sidechat") {
        const existing = replaceBlank ? undefined : lastSideChat;
        const tab: SideChatTab = existing ?? `sidechat:${createRequestId()}`;
        if (!existing) {
          const number = ++sideChatSequence.current;
          const label = number > 1 ? `${tools.sidechat} ${number}` : tools.sidechat;
          setSideChatNames((names) => ({ ...names, [tab]: label }));
        }
        openTab(tab, replaceBlank);
        return;
      }
      if (tool === "changes") setChangesVisited(true);
      openTab(tool, replaceBlank);
    },
    [lastSideChat, openTab, projectSelectionPending, projectless],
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
    (after?: BrowserTab) => {
      const tab = `blank-${++blankSequence.current}` as const;
      openTab(tab, undefined, after);
      setFocusSearch(tab);
    },
    [openTab],
  );
  const {
    browsers,
    browserMenu,
    setBrowserMenu,
    renameBrowser,
    setRenameBrowser,
    browserFeedback,
    dismissBrowserMenu,
    openBrowser,
    updateBrowser,
    browserMenuItems,
    forgetBrowser,
  } = useProjectBrowserTabs({ visible, openTab, newBlank });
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
    openTab,
    turnReview,
    onClose,
  ]);

  function closeTab(tool: ToolTab) {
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
      forgetSideChat(workspace.path, tool.slice("sidechat:".length), sideDrafts);
      setSideChatNames((names) => {
        const next = { ...names };
        delete next[tool];
        return next;
      });
      if (tool === lastSideChat) setLastSideChat(next.findLast(isSideChatTab));
    }
    if (tool === active) {
      const neighbor = next[index] ?? next[index - 1];
      if (neighbor) select(neighbor);
      else setActive(null);
    }
    if (tool === "turn-review") turnReview?.close(!next.length);
    else if (!next.length) onClose();
  }
  const expandLabel = expanded ? "退出完整视图" : "进入完整视图";
  const closeLabel = changesActive && expanded ? "返回聊天" : "关闭右侧栏";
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
      aria-label="项目工具"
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
              request?.tool === "changes"
                ? request
                : undefined
            }
            sideChatLabel={(tab) => sideChatNames[tab] ?? tools.sidechat}
            browserLabel={(tab) => {
              const browser = browsers[tab];
              return browser?.name || parseBrowserAddress(browser?.url)?.host;
            }}
            onBrowserMenu={(tab, anchor) => setBrowserMenu({ tab, anchor })}
            fileLabel={(tab) => {
              const file = isSkillTab(tab) ? skillFiles[tab] : undefined;
              return file ? `${file.name} · SKILL.md` : undefined;
            }}
            onSelect={select}
            onClose={closeTab}
          />
        )}
        <button
          type="button"
          className="tools-add"
          aria-label="新建空白标签页"
          data-hover-tag="新建空白标签页"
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
        {browserFeedback && "copied" in browserFeedback ? "已复制网址。" : null}
      </span>
      {browserFeedback && "error" in browserFeedback && (
        <p className="browser-tab-feedback" role="alert">
          {browserFeedback.error}
        </p>
      )}
      {visible && browserMenu && browsers[browserMenu.tab] && (
        <ContextActionMenu
          label="浏览器标签操作"
          key={browserMenu.tab}
          anchor={browserMenu.anchor}
          items={browserMenuItems(browserMenu.tab, browserMenu.anchor)}
          onDismiss={dismissBrowserMenu}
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
      {tabs.filter(isSideChatTab).map((tab) => (
        <div
          key={tab}
          role="tabpanel"
          id={`${id}-panel-${tab}`}
          aria-labelledby={`${id}-tab-${tab}`}
          className="project-tool-body"
          data-tool-panel="sidechat"
          hidden={active !== tab}
          inert={!visible || active !== tab}
        >
          <SideChatTool
            tab={tab}
            active={visible && active === tab}
            workspacePath={workspace.path}
            drafts={sideDrafts}
            projectSelectionPending={projectSelectionPending}
            workspaceName={workspace.name}
            onOpenChanges={
              !projectless && !projectSelectionPending ? () => open("changes") : undefined
            }
            reportLock={reportSideChatLock}
          />
        </div>
      ))}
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
  reportLock,
}: {
  tab: SideChatTab;
  active: boolean;
  workspacePath: string;
  workspaceName: string;
  onOpenChanges?: () => void;
  drafts?: Map<string, string>;
  projectSelectionPending?: boolean;
  reportLock: (tab: SideChatTab, reason: string) => void;
}) {
  const onProjectNavigationLock = useCallback(
    (reason: string) => reportLock(tab, reason),
    [reportLock, tab],
  );
  return (
    <SideChatPanel
      conversationId={tab.slice("sidechat:".length)}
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
