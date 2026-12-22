import { ThreadRemovalContext } from "./features/app/components/menus/SidebarThreadActions";
import { useDesktopStartup } from "./features/app/hooks/useDesktopStartup";
import { useWindowSettingsNavigation } from "./features/app/hooks/useWindowSettingsNavigation";
import { useWindowPointer } from "./features/app/hooks/useWindowPointer";
import { useWindowShortcuts } from "./features/app/hooks/useWindowShortcuts";
import { openSkillFile } from "@renderer/features/projectTools/skillFileNavigation";
import { ResourceNavigationProvider } from "./features/composer/resourceNavigation";
import { useDesktopNoticeActivation } from "./features/app/hooks/useDesktopNoticeActivation";
import { useDesktopNotificationFocus } from "./features/app/hooks/useDesktopNotifications";
import { PluginPage } from "./features/settings/components/extensions/PluginPage";
import { UsagePage } from "./features/home/components/UsagePage";
import { useUsageStatistics } from "./features/home/hooks/useUsageStatistics";
import { markThreadRead } from "./features/app/hooks/threadUnread";
import { flushSync } from "react-dom";
import { useEffect, useRef, useState } from "react";
import "./features/app/components/window-workbench.css";
import { WindowTitlebar } from "./features/app/components/WindowTitlebar";
import { ModelCatalogNotice } from "./features/composer/components/controls/ModelCatalogNotice";
import { StartupPage } from "./features/app/components/StartupPage";
import type { WindowCommands } from "./features/app/utils/windowCommands";
import { useWindowChrome } from "./features/layout/hooks/useWindowChrome";
import { NavigationRail } from "./features/app/components/NavigationRail";
import { useCompactSidebar, useSplitSidebar } from "./features/app/hooks/useCompactSidebar";
import { UpdateButton } from "./features/app/components/UpdateButton";
import { Sidebar } from "./features/app/components/sidebar/Sidebar";
import {
  canStartNewChat,
  prepareNewChat,
  useWindowNavigation,
} from "./features/app/hooks/useWindowNavigation";
import { useMainChatReveal } from "./features/app/hooks/useMainChatReveal";
import { Home } from "./features/home/components/Home";
import type { NewChatPromptDraft } from "./features/home/hooks/usePluginPromptHandoff";
import { ThreadRunningProvider } from "./features/threads/components/navigation/ThreadRunningProvider";
import type { SettingsSectionId } from "./features/settings/components/SettingsCenterSections";
import { ManageExtensions } from "./features/settings/components/extensions/ManageExtensions";
import { SettingsCenter } from "./features/settings/components/SettingsCenter";
import { useWindowShortcutPreference } from "./features/settings/preferences/windowShortcutPreference";
import { readingHistoryLock, textDraftLock } from "./features/workspaces/utils/projectPickerLock";
import { useWindowWorkspace } from "./features/workspaces/hooks/useWindowWorkspace";
import { ProjectEditor } from "./features/workspaces/components/ProjectEditor";
import type { Workspace } from "@shared/workspace/workspace";
import {
  pickProjectSourceDirectory,
  removeSavedProject,
  saveProjectSourceSettings,
} from "./services/workspaces/projectEditor";
import { ComposerModelCatalogContext } from "./features/composer/hooks/useComposerModels";

import { WindowShortcutHints } from "./features/app/utils/windowShortcutHints";

export function App() {
  useDesktopNotificationFocus();
  const { sidebarThreadPreview, ...state } = useWindowWorkspace();
  const workspacePath = state.workspace?.path;
  const selectedThread = state.navigation?.activeThreadId;
  useEffect(() => {
    if (workspacePath && selectedThread) markThreadRead(workspacePath, selectedThread);
  }, [workspacePath, selectedThread]);
  const {
    modelCatalog,
    modelStatus,
    modelNoticeHandled,
    startupModelIssue,
    setModelNoticeHandled,
    startupStatus,
    warming,
    setWarming,
  } = useDesktopStartup(state);
  const chrome = useWindowChrome(state.desktop);
  const history = useWindowNavigation(state);
  const usage = useUsageStatistics(state.desktop && !warming, history.usageOpen);
  const shortcutPreference = useWindowShortcutPreference();
  const widePane = useState(false);
  const splitPane = useState(true);
  const [collapsed, setCollapsed] = useSplitSidebar() ? splitPane : widePane;
  const {
    settingsSection,
    requestedPlugin,
    pluginPage,
    showSettings,
    pluginsOpen,
    pluginManagementOpen,
    setPluginManagementOpen,
    pluginDetailForward,
    setPluginDetailForward,
    canReopenPluginGallery,
    initialPluginNavigation,
    enterSettings,
    openSettings,
    closeSettings,
    exitPluginGallery,
    reopenPluginGallery,
  } = useWindowSettingsNavigation(
    JSON.stringify([workspacePath, selectedThread, history.usageOpen]),
  );
  const [editingProject, setEditingProject] = useState<Workspace | null>(null);
  const [projectEditMode, setProjectEditMode] = useState<boolean | "rename">(false);
  function editProject(project: Workspace, mode: boolean | "rename" = false) {
    setProjectEditMode(mode);
    setEditingProject(project);
  }
  const { mainChatReveal, bodySearchNotice, revealChat, revealBodyHit } = useMainChatReveal(state, {
    blocked: showSettings || Boolean(editingProject) || history.replaying || state.busy,
    closeUsage: history.closeUsage,
  });
  const compact = useCompactSidebar();
  const rail = state.desktop && !compact;
  const updateButton = state.desktop && !warming ? <UpdateButton onOpen={enterSettings} /> : null;
  const hideSidebar = chrome.custom && rail && collapsed;
  const panel = useRef<HTMLElement>(null);
  function showProjects() {
    if (history.usageOpen) flushSync(history.closeUsage);
    if (showSettings || hideSidebar) {
      flushSync(() => {
        closeSettings();
        setCollapsed(false);
      });
    }
    panel.current?.focus({ preventScroll: true });
  }
  function toggleSidebar() {
    setCollapsed((value) => !value);
  }
  const canQueueSidebarThread =
    !showSettings &&
    !editingProject &&
    !history.replaying &&
    (!state.navigationLock || state.navigationLock === readingHistoryLock);
  const workspaceCommandsEnabled =
    !showSettings && !history.usageOpen && !history.replaying && !state.busy;
  const newChatEnabled = workspaceCommandsEnabled && canStartNewChat(state);
  const projectCommandsEnabled = workspaceCommandsEnabled && !state.projectNavigationLock;
  async function startNewChat() {
    if (newChatEnabled && (await prepareNewChat(state))) revealChat();
  }
  useDesktopNoticeActivation(state, {
    ready: () => !warming && !editingProject && !history.replaying,
    async newChat() {
      if (canStartNewChat(state) && (await prepareNewChat(state))) {
        closeSettings({ restoreFocus: false });
        revealChat();
      }
    },
    petSettings: () => enterSettings("pets"),
    async openThread(route) {
      const path =
        route.local || route.workspacePath.startsWith("local-chat:")
          ? "local-chat:"
          : route.workspacePath;
      if (!(await state.openBodySearchThread(path, route.threadId))) return;
      closeSettings({ restoreFocus: false });
      revealChat();
    },
  });
  const [newChatPrompt, setNewChatPrompt] = useState<NewChatPromptDraft>();
  const preparingPrompt = useRef(false);
  const appendToBlankDraft =
    Boolean(state.workspace) &&
    state.navigation?.activeThreadId === null &&
    !state.navigationError &&
    !state.loading &&
    !state.selecting &&
    !state.switching &&
    state.navigationLock === textDraftLock;
  const canUsePluginPrompt =
    state.desktop &&
    !warming &&
    !editingProject &&
    !history.usageOpen &&
    !history.replaying &&
    !newChatPrompt &&
    (appendToBlankDraft ||
      (canStartNewChat(state) &&
        ((state.workspace && state.workspace.kind !== "projectless") ||
          !state.projectNavigationLock)));
  async function usePluginPrompt(text: string, pluginId?: string) {
    if (!canUsePluginPrompt || preparingPrompt.current || !text.trim()) return;
    const page = JSON.stringify(pluginPage.current?.snapshotNavigation());
    const workspace = state.workspace;
    preparingPrompt.current = true;
    try {
      if (!appendToBlankDraft && !(await prepareNewChat(state))) return;
      if (JSON.stringify(pluginPage.current?.snapshotNavigation()) !== page) return;
      setNewChatPrompt({
        id: Symbol(),
        text,
        pluginId,
        destination:
          workspace && (appendToBlankDraft || workspace.kind !== "projectless")
            ? {
                path: workspace.path,
                version: state.selectionVersion + Number(!appendToBlankDraft),
              }
            : { previousPath: workspacePath },
        consume: () => setNewChatPrompt(undefined),
      });
      closeSettings({ restoreFocus: false });
      revealChat();
    } finally {
      preparingPrompt.current = false;
    }
  }
  function openFolder() {
    if (projectCommandsEnabled) void state.choose();
  }
  const blocked = state.navigationLock || undefined;
  const projectBlocked = blocked || state.projectNavigationLock || undefined;
  const activityButton = useRef<HTMLButtonElement>(null);
  const commands: WindowCommands = {
    newChat: { run: startNewChat, enabled: newChatEnabled, disabledReason: blocked },
    openFolder: {
      run: openFolder,
      enabled: projectCommandsEnabled,
      disabledReason: projectBlocked,
    },
    openSettings: { run: openSettings, enabled: !showSettings },
    goBack: {
      run() {
        if (pluginsOpen) {
          if (!pluginPage.current?.goBack()) exitPluginGallery();
        } else if (showSettings) closeSettings();
        else history.goBack();
      },
      enabled: showSettings || history.canGoBack,
      disabledReason: projectBlocked,
    },
    goForward: {
      run() {
        if (pluginsOpen) pluginPage.current?.goForward();
        else if (canReopenPluginGallery) reopenPluginGallery();
        else history.goForward();
      },
      enabled: pluginsOpen
        ? pluginDetailForward
        : !showSettings && (canReopenPluginGallery || history.canGoForward),
      disabledReason: projectBlocked,
    },
    openActivity: {
      enabled: state.desktop && !showSettings && !history.usageOpen,
      run() {
        if (hideSidebar) flushSync(() => setCollapsed(false));
        activityButton.current?.focus({ preventScroll: true });
        activityButton.current?.click();
      },
    },
    openHelp: { run: () => enterSettings("shortcuts"), enabled: !showSettings },
  };
  useWindowPointer(state.desktop, warming, commands);
  useWindowShortcuts(chrome.custom, showSettings, warming, commands, shortcutPreference.bindings);
  function renderSettings(
    open: boolean,
    section: SettingsSectionId,
    onClose = closeSettings,
    browse = () => enterSettings("plugins"),
    openPlugin: (pluginId: string, key: string) => void = (pluginId) =>
      enterSettings("plugins", pluginId),
  ) {
    return (
      <SettingsCenter
        open={open}
        initialSection={section}
        onClose={onClose}
        composerSubmitPreferenceEnabled
        gitDiffPreferenceEnabled
        windowShortcutPreference={chrome.custom ? shortcutPreference : undefined}
        codex={
          state.desktop
            ? {
                workspacePath,
                openPlugins: () => enterSettings("plugins"),
                extensions: (
                  <ManageExtensions
                    workspacePath={workspacePath}
                    onBrowseDirectory={browse}
                    onOpenPlugin={openPlugin}
                  />
                ),
              }
            : undefined
        }
        projects={
          state.desktop
            ? {
                items: state.projects,
                loaded: state.projectsLoaded,
                registeredCount: state.registeredProjectCount,
                loadError: state.projectsError,
                actionError: state.error,
                busy: state.busy || history.replaying,
                blockedReason: state.projectNavigationLock || state.navigationLock,
                refresh: state.refreshProjects,
                choose: state.choose,
                edit: editProject,
                openWorktree: async (source, target) => {
                  const changed = await state.onOpenRegisteredWorktree?.(source, target);
                  if (changed) closeSettings();
                  return Boolean(changed);
                },
              }
            : undefined
        }
      />
    );
  }
  return (
    <ComposerModelCatalogContext.Provider value={modelCatalog}>
      <WindowShortcutHints.Provider
        value={{
          bindings: chrome.custom ? shortcutPreference.bindings : undefined,
          activityButton,
        }}
      >
        <div
          className="window-frame"
          data-custom={chrome.custom}
          data-navigation-rail={rail && !warming}
        >
          {chrome.custom && (
            <WindowTitlebar
              collapsed={hideSidebar}
              maximized={chrome.maximized}
              refresh={chrome.refresh}
              onToggleSidebar={toggleSidebar}
              hideHistory={pluginsOpen && pluginManagementOpen}
              sidebarId={
                pluginsOpen && !pluginManagementOpen ? "plugin-sidebar" : "workspace-sidebar"
              }
              sidebarToggleDisabled={
                warming ||
                pluginManagementOpen ||
                (!pluginsOpen && (showSettings || history.usageOpen)) ||
                compact
              }
              commands={warming ? {} : commands}
              shortcutBindings={shortcutPreference.bindings}
            />
          )}
          {warming && (
            <StartupPage
              pending={startupStatus}
              onContinue={() => {
                flushSync(() => setWarming(false));
                document.getElementById("home")?.focus({ preventScroll: true });
              }}
            />
          )}
          {rail && !warming && (
            <NavigationRail
              updateButton={updateButton}
              expanded={!showSettings && !hideSidebar && !history.usageOpen}
              usageOpen={!showSettings && history.usageOpen}
              onOpenUsage={
                history.canOpenUsage
                  ? () => {
                      closeSettings();
                      history.openUsage();
                    }
                  : undefined
              }
              pluginsOpen={pluginsOpen}
              onOpenPlugins={() =>
                pluginsOpen ? pluginPage.current?.openGallery() : enterSettings("plugins")
              }
              settingsOpen={showSettings && !pluginsOpen}
              onShowProjects={showProjects}
              onOpenSettings={showSettings && !pluginsOpen ? closeSettings : openSettings}
            />
          )}
          <div
            className="shell"
            hidden={showSettings || warming || history.usageOpen}
            inert={showSettings || warming || history.usageOpen}
            data-sidebar-collapsed={hideSidebar}
          >
            <ResourceNavigationProvider
              workspacePath={workspacePath}
              onTheme={() => enterSettings("appearance")}
              onComputer={() => enterSettings("computerUse")}
              onPlugin={(id) => enterSettings("plugins", id)}
            >
              <ThreadRemovalContext.Provider
                value={{
                  path: workspacePath,
                  selected: selectedThread,
                  deselect: () => state.onActivate(null, { reportError: false }),
                  reportError: state.reportThreadError,
                }}
              >
                <ThreadRunningProvider>
                  <Sidebar
                    onActivity={async (path, thread, sideParent) => {
                      if (editingProject || history.replaying) return false;
                      const selectedPath = await state.openBodySearchThread(
                        path.startsWith("local-chat:") ? "local-chat:" : path,
                        sideParent ?? thread,
                      );
                      if (!selectedPath) return false;
                      closeSettings({ restoreFocus: false });
                      history.closeUsage();
                      revealChat(
                        sideParent
                          ? { path: selectedPath, parent: sideParent, id: thread }
                          : undefined,
                      );
                      return true;
                    }}
                    updateButton={rail ? null : updateButton}
                    panelRef={panel}
                    rail={rail}
                    hidden={hideSidebar}
                    desktop={state.desktop}
                    searchVisible={!showSettings && !editingProject}
                    onBodyHit={revealBodyHit}
                    workspace={state.workspace}
                    loading={state.loading}
                    projectsLoaded={state.projectsLoaded}
                    preloadNextProject={state.desktop && !warming}
                    projects={state.projects}
                    projectsError={state.projectsError}
                    onProjectsRefresh={state.refreshProjects}
                    onOpenProject={state.onOpenProject}

                    onEditProject={state.desktop && !state.navigationLock ? editProject : undefined}
                    navigation={state.navigation}
                    threadPreview={sidebarThreadPreview}
                    localThreads={state.localThreads}
                    onOpenLocalThread={state.openLocalThread}
                    busy={
                      state.busy || history.replaying || showSettings || Boolean(editingProject)
                    }
                    projectSelectionPending={canQueueSidebarThread && state.selecting}
                    threadSwitchPending={
                      canQueueSidebarThread &&
                      !state.selecting &&
                      (state.switching || state.navigationLock === readingHistoryLock)
                    }
                    projectLocked={Boolean(state.projectNavigationLock)}
                    navigationError={state.navigationError}
                    onChoose={openFolder}
                    onChooseForNewChat={state.chooseForNewChat}
                    onRefresh={state.refresh}
                    onActivate={state.onActivate}
                    onRevealMainChat={revealChat}
                    onOpenUsage={history.canOpenUsage ? history.openUsage : undefined}
                    onOpenSettings={openSettings}
                  />
                  <Home
                    {...state}
                    mainChatReveal={mainChatReveal}
                    bodySearchNotice={
                      bodySearchNotice &&
                      bodySearchNotice.path === workspacePath &&
                      bodySearchNotice.threadId === selectedThread
                        ? bodySearchNotice.message
                        : undefined
                    }
                    onNewChat={newChatEnabled ? () => void startNewChat() : undefined}
                    onOpenUsage={
                      state.desktop && history.canOpenUsage ? history.openUsage : undefined
                    }
                    newChatPrompt={newChatPrompt}
                  />
                </ThreadRunningProvider>
              </ThreadRemovalContext.Provider>
            </ResourceNavigationProvider>
          </div>
          {state.desktop &&
            !warming &&
            !showSettings &&
            !editingProject &&
            !history.usageOpen &&
            !modelNoticeHandled &&
            (modelStatus === "error" || modelStatus === "empty") && (
              <ModelCatalogNotice
                status={modelStatus}
                key={workspacePath}
                workspacePath={workspacePath}
                managed={
                  modelCatalog.getState().workspacePath === workspacePath &&
                  !!modelCatalog.getState().ccsMarker
                }
                conflict={!!modelCatalog.getState().privateProfile}
                issue={startupModelIssue}
                onRetry={() => void modelCatalog.recover(workspacePath)}
                onDismiss={() => setModelNoticeHandled(true)}
                onConfigure={() => {
                  setModelNoticeHandled(true);
                  enterSettings("configuration");
                }}
              />
            )}
          {history.usageOpen && !showSettings && !warming && (
            <UsagePage {...usage} onBack={history.closeUsage} />
          )}
          {pluginsOpen && (
            <PluginPage
              key={requestedPlugin}
              ref={pluginPage}
              initialPluginId={requestedPlugin}
              sidebarCollapsed={hideSidebar}
              onManagementChange={setPluginManagementOpen}
              renderManagement={({ browse, open, back }) =>
                renderSettings(true, "extensions", back, browse, open)
              }
              initialNavigation={initialPluginNavigation}
              workspacePath={workspacePath}
              onUsePrompt={
                canUsePluginPrompt
                  ? (text, pluginId) => void usePluginPrompt(text, pluginId)
                  : undefined
              }
              onBack={exitPluginGallery}
              onForwardAvailabilityChange={setPluginDetailForward}
              onOpenSkill={({ name, markdown }, handle, opener) => {
                if (!openSkillFile(workspacePath, name, markdown, handle, opener)) return false;
                closeSettings({ restoreFocus: false });
                return true;
              }}
            />
          )}
          {renderSettings(
            !pluginsOpen && showSettings,
            settingsSection === "plugins" ? "general" : (settingsSection ?? "general"),
          )}
          {editingProject && (
            <ProjectEditor
              project={editingProject}
              confirmRemoval={projectEditMode === true}
              renameOnly={projectEditMode === "rename"}
              actions={{
                pick: pickProjectSourceDirectory,
                async save(workspacePath, name, sourceDirectories) {
                  const updated = await saveProjectSourceSettings({
                    workspacePath,
                    name,
                    sourceDirectories,
                    expected: {
                      name: editingProject.name,
                      sourceDirectories: editingProject.sourceDirectories ?? [],
                    },
                  });
                  state.applyProjectEdit(workspacePath, updated);
                },
                async remove(workspacePath) {
                  const { workspace } = await removeSavedProject(workspacePath);
                  state.applyProjectEdit(workspacePath, workspace);
                },
              }}
              onClose={() => {
                setEditingProject(null);
                if (document.activeElement !== document.body) return;
                const fallback = showSettings
                  ? document.querySelector<HTMLElement>(
                      '.settings-center :is(input[type="search"], [role="status"])',
                    )
                  : panel.current;
                fallback?.focus({ preventScroll: true });
              }}
            />
          )}
        </div>
      </WindowShortcutHints.Provider>
    </ComposerModelCatalogContext.Provider>
  );
}
