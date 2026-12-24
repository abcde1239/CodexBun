import { createActivityIndex } from "@shared/conversation/liveActivity.ts";
import { inboundAgentRequests } from "./rpc/inboundAgentRequests.ts";
import { diagnostics } from "../observability/diagnostics.ts";
import { agentDiagnosticsRequests } from "./rpc/agentDiagnosticsRequests.ts";
import { launchVerifiedUpdate } from "../../platform/windows/updates/install.ts";
import { createAppUpdates } from "../updates/appUpdates.ts";
import desktopPackage from "../../../../package.json" with { type: "json" };
import { createAgentThemeTool } from "../../tools/themes/agentThemeTool";
import { navigationRequests } from "./rpc/navigationRequests.ts";
import { cloneRequests } from "./rpc/cloneRequests.ts";
import { pairingRequests } from "./rpc/pairingRequests.ts";
import { browserRequests } from "./rpc/browserRequests.ts";
import { providerRequests } from "./rpc/providerRequests.ts";
import { resourceRequests } from "./rpc/resourceRequests.ts";
import { externalAgentRequests } from "./rpc/externalAgentRequests.ts";
import { chatRequests } from "./rpc/chatRequests.ts";
import { projectsRequests } from "./rpc/projectsRequests.ts";
import { integrationsRequests } from "./rpc/integrationsRequests.ts";
import type { DesktopRequests } from "./rpc/types.ts";
import {
  publishCatalog,
  publishProvider,
  publishResources,
  publishReview,
  publishScopedComputer,
  registerWindowView,
} from "./windowEvents.ts";
import { onceOnClose } from "../../platform/storage/resourceCleanup.ts";
import { createComposerResourceHandles } from "../../codex/resources/composerResources.ts";
import { usageStore } from "../../codex/runtime/usageStore.ts";
import {
  hostToolPreferences,
  resourceManager,
} from "../../workspace/resources/resourceManagement.ts";
import { projectRepositoryLabel } from "../../tools/git/actions.ts";
import { desktopNotifications } from "../../platform/notifications.ts";
import { waitForForegroundIdle } from "../../platform/windows/foregroundInput.ts";
import {
  dispatchBackgroundPointer,
  injectSyntheticPenPath,
  readSyntheticPenGeometry,
} from "../../platform/windows/input/syntheticPointer.ts";
import { chromiumBridge } from "../../tools/browser/extension/bridgeManager.ts";
import { ensureWindowsNoticeRegistration } from "../../platform/windows/noticeRegistration.ts";
import {
  deliverWindowsNotice,
  takeNoticeActivation,
} from "../../platform/windows/noticeActivation.ts";
import { codexProjectExchange } from "../../workspace/threads/projectExchange.ts";
import { planProgressStore } from "../../codex/turns/planProgressStore.ts";
import { transcriptDocument } from "./transcriptDocument.ts";
import { readProjectThreadPreview } from "../../codex/threads/projectThreads.ts";
import { createThreadBodySearch } from "../../workspace/threads/threadBodySearch.ts";
import { mergeThreads, rejectArchivedRoute } from "../../workspace/threads/threadCatalog.ts";
import { mkdir, lstat, realpath } from "node:fs/promises";
import { localLocation } from "@shared/workspace/localLocation.ts";
import { join } from "node:path";
import { homedir } from "node:os";
import { createProviderStore, installProviderStore } from "../../codex/providers/providerStore.ts";
import { createStartupModelCatalog } from "../../codex/runtime/startupModelCatalog.ts";
import { createDesktopMobileRuntime } from "../mobile/desktopMobileRuntime.ts";
import { createArtifactReceipts } from "../../codex/turns/artifactReceipts.ts";
import { createThreadStore } from "../../workspace/threads/store/threadStore.ts";
import type { DesktopCatalogChanged, DesktopRPC, WindowChromeState } from "@shared/desktopRpc.ts";
import { createComputerUseSettings } from "../../tools/computer/settings.ts";
import { createComputerSessionGrants } from "../../workspace/turns/computerSessionGrants.ts";
import { createConcurrentWindowWorkspace } from "../../workspace/lanes/concurrentWindowWorkspace.ts";
import { createLinkBrowser } from "../../tools/browser/preview/browserPreview.ts";
import { windowsStartupFrame } from "../../platform/windowFrame.ts";
import {
  createWindowsFolderPicker,
  startWindowsFolderPickerWorker,
} from "../../platform/windows/folderPicker/windowsFolderPicker.ts";
import type { DetachedReviewEvent } from "../../workspace/reviews/detachedReviews.ts";
import { createWorktreeRecovery } from "../../workspace/worktrees/worktreeRecovery.ts";
import { scheduleWorktreeRecovery } from "../../workspace/worktrees/worktreeRecoverySchedule.ts";
import {
  worktreeIdleForRecovery,
  localChatIdleForStorage,
} from "../../workspace/createWindowWorkspace.ts";
import {
  createProjectlessDirectoryStore,
  projectlessProtectedPaths,
} from "../../workspace/localChat/localScratch.ts";
import { createWindowClosePreference } from "../../platform/windowClosePreference.ts";
import { createFullAccessPolicy } from "../../workspace/policy/fullAccessPolicy.ts";
import { createScopedComputer } from "../../platform/windows/scopedComputer.ts";
import { createCuaBrowserConnection } from "../../platform/windows/cua/cuaBrowserConnection.ts";
import {
  applyInstallerCuaDriver,
  localCuaUpdate,
  ensureCuaDriver,
  storageForCuaDriver,
} from "../../platform/windows/cua/cuaDriverRuntime.ts";
import { provisionInstallerComponents } from "../installer/installerComponents.ts";
import { createArchivedStorageCleanup } from "../../workspace/localChat/archivedStorageCleanup.ts";
import { createWorktreeLocationStore } from "../../tools/git/worktreeLocationStore.ts";
import { environmentStore } from "../../platform/storage/environmentStore.ts";
import { revealUserConfig } from "../../codex/resources/revealUserConfig.ts";
import { createDeviceStorageReader } from "../../workspace/localChat/deviceStorage.ts";
import { wallpaperThemeRequests } from "./rpc/wallpaperThemeRequests.ts";
import { createEngineOverrideStore } from "../../codex/runtime/engineOverrides.ts";
import { createCliRuntime } from "../../codex/runtime/cliRuntime.ts";
import { attachDesktopPets } from "../pets/desktopPets.ts";

import { windowApprovals } from "../../workspace/turns/windowApprovals.ts";
import { drainWindowResources } from "./windowShutdown.ts";
import { startWindowStartup } from "./windowStartup.ts";
import { attachWorkspaceTray } from "./workspaceTray.ts";
import type { DesktopActivation } from "@shared/app/notifications.ts";

export async function openWorkspaceWindow(
  options?: Parameters<typeof createConcurrentWindowWorkspace>[1],
) {
  const diagnosticsOwner = {};
  const mobile = createDesktopMobileRuntime();
  const sdk = await import("electrobun/main");
  const { BrowserView, BrowserWindow, Screen, Tray, Utils } = sdk;
  diagnostics.initialize(Utils.paths.userData);
  const appUpdates = createAppUpdates({
    userData: Utils.paths.userData,
    version: desktopPackage.version,
    enabled:
      process.platform === "win32" &&
      process.arch === "x64" &&
      sdk.BuildConfig.getSync().channel === "stable",
    driver: {
      inspect: (signal) => localCuaUpdate(Utils.paths.userData, signal),
      busy: () => Boolean(scopedComputer.activeTask()),
      async update(fromVersion, targetVersion, signal) {
        const result = await applyInstallerCuaDriver(
          { action: "update", fromVersion, targetVersion },
          { userData: Utils.paths.userData, signal, offline: false },
        );
        if (result !== "updated" && result !== "existing") throw Error("Driver unavailable");
      },
    },
    reveal: (path) => Utils.showItemInFolder(path),
    installation: {
      async confirm(version) {
        if (closing || backgrounded) return false;
        const { response } = await Utils.showMessageBox({
          type: "warning",
          title: "更新 CodexBun",
          message: `现在重启并更新至 ${version}？`,
          detail: "正在运行的任务会中断。请先保存工作，安装完成后将自动重新打开 CodexBun。",
          // Native dialog fallback returns zero. Only an explicit second choice may exit.
          buttons: ["稍后", "重启并更新"],
          defaultId: 0,
          cancelId: 0,
        });
        return !closing && response === 1;
      },
      launch: launchVerifiedUpdate,
      quit,
    },
    onChange: () => {
      if (!closing) rpc.send.appUpdateChanged(null);
    },
    notify(version, ready) {
      const preferences = notices.preferences();
      if (!closing && preferences.enabled)
        Utils.showNotification({
          title: `CodexBun ${version}`,
          body: ready
            ? "更新已下载，在设置 → 关于中重启并更新。"
            : "有新版本可用，在设置 → 关于中查看。",
          silent: !preferences.sound,
        });
    },
  });
  const binary = options?.binary ?? process.env.CODEXBUN_CODEX_BINARY;
  const cli = createCliRuntime(
    Utils.paths.userData,
    binary,
    () =>
      Utils.openFileDialog({
        canChooseDirectory: false,
        canChooseFiles: true,
        allowsMultipleSelection: false,
        ...(process.platform === "win32" && { allowedFileTypes: "exe" }),
      }),
    publishResources,
    (notice) => {
      if (!closing) rpc.send.cliUpdateChanged(notice);
    },
  );
  const linkBrowser = createLinkBrowser(sdk);
  let maintenance: ReturnType<typeof setTimeout> | undefined;
  let notificationFocused = true;
  let backgrounded = false;
  let closing = false;
  let shutdownComplete = false;
  let startup: ReturnType<typeof startWindowStartup> | undefined;
  let tray: ReturnType<typeof attachWorkspaceTray> | undefined;
  let installerProvisioning: Promise<void> | undefined;
  const plans = planProgressStore(join(Utils.paths.userData, "plan-progress.sqlite"));
  const notices = desktopNotifications(
    join(Utils.paths.userData, "notifications.json"),
    (title, body, silent, id, alternateSound) => {
      if (process.platform === "win32")
        void ensureWindowsNoticeRegistration()
          .then(() => deliverWindowsNotice(title, body, silent, id, undefined, alternateSound))
          .catch((error) => console.warn(error.message));
      else Utils.showNotification({ title, body, silent });
    },
  );

  const environmentDefaults = environmentStore(join(homedir(), ".codexbun", "environments"));
  const providers = createProviderStore(Utils.paths.userData);
  installProviderStore(providers);
  const fallbackPicker = () =>
    Utils.openFileDialog({
      canChooseDirectory: true,
      canChooseFiles: false,
      allowsMultipleSelection: false,
    });
  const folderPickerWorker =
    process.platform === "win32" && typeof Bun !== "undefined"
      ? (await import("../../platform/windows/folderPicker/windowsFolderPickerSource.ts")).default
      : undefined;
  const projectPicker = folderPickerWorker
    ? createWindowsFolderPicker({
        owner: () => window.ptr,
        fallback: fallbackPicker,
        startWorker: () => startWindowsFolderPickerWorker(folderPickerWorker),
      })
    : undefined;
  const worktreeLocation = createWorktreeLocationStore(
    Utils.paths.userData,
    () => projectPicker?.pick() ?? fallbackPicker(),
  );
  const store = createThreadStore(join(Utils.paths.userData, "threads"));
  const engineOverrides = createEngineOverrideStore(Utils.paths.userData);
  const windowClose = createWindowClosePreference(Utils.paths.userData, Utils.showMessageBox);
  const fullAccessPolicy = createFullAccessPolicy(Utils.paths.userData);
  const computerSessionGrants = createComputerSessionGrants();
  const computerSettings = createComputerUseSettings(Utils.paths.userData);
  const scopedComputer = createScopedComputer(Utils.paths.userData, (signal) =>
    ensureCuaDriver(Utils.paths.userData, signal),
  );
  const chromeTab = createCuaBrowserConnection(scopedComputer.enabled, (signal) =>
    ensureCuaDriver(Utils.paths.userData, signal),
  );
  const disconnectChromeTab = () => chromeTab.manage({ action: "disconnect" });
  const directories = createProjectlessDirectoryStore(
    join(Utils.paths.userData, "local-chats"),
    () => projectlessProtectedPaths(store),
    () => projectPicker?.pick() ?? fallbackPicker(),
  );
  const computerFiles = storageForCuaDriver(Utils.paths.userData);
  function scheduleMaintenance() {
    // Let the first visible frame and initial directory reads run before disk cleanup.
    maintenance = setTimeout(() => {
      if (closing) return;
      appUpdates.start();
      void linkBrowser.cleanupRetiredProfiles().catch(() => {});
      void computerFiles
        .maintain()
        .catch((error) => console.warn("Could not clean computer task files", error));
    }, 1500);
    maintenance.unref?.();
  }
  const manageArchivedStorage = createArchivedStorageCleanup({
    userData: Utils.paths.userData,
    codexHome: () => process.env.CODEX_HOME || join(homedir(), ".codex"),
    registeredPaths: () => projectlessProtectedPaths(store),
    idle: localChatIdleForStorage,
  });
  const worktreeRecovery = createWorktreeRecovery(
    Utils.paths.userData,
    (path) => !closing && worktreeIdleForRecovery(path),
    (repo, path) => {
      const active = (p: string) => {
        const entry = store.savedProjectSettings(p);
        return !!entry && !entry.archived && !entry.removed && !entry.codexLink?.shareThreads;
      };
      return active(repo) && active(path);
    },
    Date.now,
    () => store.projectCatalog().paths,
    (path) => catalogChanged(path),
  );
  const worktreeSchedule = scheduleWorktreeRecovery(worktreeRecovery.collect);
  const getDeviceStorage = createDeviceStorageReader(
    Utils.paths.userData,
    () => process.env.CODEX_HOME || join(homedir(), ".codex"),
    () => projectlessProtectedPaths(store),
    store.sidebarCachePreview,
  );
  let desktopActivation: DesktopActivation | null = null;
  function activateDesktop(action: DesktopActivation) {
    if (closing) return;
    desktopActivation = action;
    restoreMainWindow();
  }
  const pets = attachDesktopPets(
    Utils.paths.userData,
    (state) => rpc.send.desktopPetChanged(state),
    {
      activate: restoreMainWindow,
      settings: () => activateDesktop({ command: "pet-settings" }),
      title({ workspacePath, threadId }) {
        try {
          if (workspacePath.startsWith("local-chat:"))
            return workspace.localChatTitle(threadId) ?? "本地聊天";
          const catalog = store.projectThreads(workspacePath);
          return (
            catalog.overrides?.find((row) => row.id === threadId)?.title ??
            catalog.threads.find((row) => row.id === threadId)?.title ??
            "当前会话"
          );
        } catch {
          return workspacePath.startsWith("local-chat:") ? "本地聊天" : "当前会话";
        }
      },
      open(route) {
        activateDesktop({ ...route, local: route.workspacePath.startsWith("local-chat:") });
      },
    },
  );
  const catalogOwner = new AbortController();
  const searchChatBodies = createThreadBodySearch({
    store,
    scratchBase: join(Utils.paths.userData, "local-chats"),
    binary,
    owner: catalogOwner.signal,
  });
  const { ask, askInbound, confirmDesktopAction, confirmGitUnstage, confirmBoundedGitMutation } =
    windowApprovals(
      (request) => rpc.request.reviewHostApproval(request, { maxRequestTime: 65000 }),
      (id) => rpc.send.dismissHostApproval({ id }),
      catalogOwner.signal,
      (route, title, details, owner, local) => {
        const approvals = mobile.approvals;
        if (!approvals) return local();
        return approvals.reviewDelegation(
          route.workspacePath,
          route.threadId,
          title,
          details,
          owner,
          local,
          () => !owner.aborted && mobile.approvals === approvals,
        );
      },
    );
  function catalogChanged(workspacePath: string, scope?: DesktopCatalogChanged["scope"]) {
    tray?.scheduleRefresh();
    publishCatalog(scope ? { workspacePath, scope } : { workspacePath });
    options?.onDesktopCatalogChanged?.(workspacePath, scope);
  }
  const stats = usageStore(join(Utils.paths.userData, "usage.sqlite"));
  const composerHandles = createComposerResourceHandles();
  const themeDirectory = join(Utils.paths.userData, "workbench-themes");
  const activityIndex = createActivityIndex();
  const { forProject, peek, ...agentRequests } = externalAgentRequests(
    {
      bindExternalChildren: (path, parent, lease) =>
        workspace.bindExternalChildren(path, parent, lease),
    },
    Utils.paths.userData,
    catalogOwner.signal,
    undefined,
    ({ workspacePath, parentThreadId }) => {
      if (!catalogOwner.signal.aborted)
        rpc.send.externalAgentChanged({ workspacePath, parentThreadId });
    },
    ({ workspacePath, parentThreadId }, status) => {
      if (!catalogOwner.signal.aborted && !closing) {
        notices.delegated(workspacePath, parentThreadId, status, notificationFocused);
        mobile.delegated(workspacePath, parentThreadId, status);
      }
    },
  );
  const workspace = createConcurrentWindowWorkspace(
    () => projectPicker?.pick() ?? fallbackPicker(),
    {
      binary: process.env.CODEXBUN_CODEX_BINARY,
      onEvent: () => {},
      onUsage: stats.record,
      onFirstText: stats.firstText,
      projectAgentTools: (path) => forProject(path, ask),
      desktopToolEnabled: hostToolPreferences(Utils.paths.userData).enabled,
      themeTool: createAgentThemeTool(
        themeDirectory,
        (image) => rpc.request.sampleThemeImage({ image }, { maxRequestTime: 15000 }),
        (id) => rpc.request.applyAgentTheme({ id }, { maxRequestTime: 30000 }),
      ),
      computerWindowEnabled: scopedComputer.enabled,
      computerRuntime: {
        waitForForegroundIdle,
        dispatchPointer: injectSyntheticPenPath,
        dispatchBackgroundPointer,
        readPointerGeometry: readSyntheticPenGeometry,
        resolveDriver: (signal) => ensureCuaDriver(Utils.paths.userData, signal),
        exclusive: scopedComputer.runTask,
        sharedChrome: chromeTab.current,
        readChromeProfile: computerSettings.readChromeProfile,
      },
      ...options,
      readExecutionObserver: diagnostics.readExecutionObserver,
      computerSessionGrants,
      readEngineOverrides: () => engineOverrides.read(),
      fullAccessAvailable: fullAccessPolicy.available,
      chooseToolConsent(details, signal, snapshot, remember, route) {
        return ask(
          snapshot ? "允许 Windows 桌面截图？" : "允许本次工具调用？",
          details,
          signal,
          remember,
          route,
        );
      },
      mobileQuestionsAvailable: () => Boolean(mobile.approvals),
      reviewMobileTool(path, thread, message, signal, current, allowSession, local) {
        const owner = AbortSignal.any([signal, catalogOwner.signal]);
        const approvals = mobile.approvals;
        if (approvals)
          return approvals.reviewPlugin(path, thread, message, owner, local, current, allowSession);
        return local?.(owner) ?? Promise.resolve("deny");
      },
      async mobileComputerReviewerBinding() {
        if (!mobile.approvals) return;
        const { bindingId, instanceId, bound, enabled, permissions } = await mobile.pairing.state();
        if (bound && enabled && bindingId && instanceId && permissions?.approveRequests === true)
          return JSON.stringify([instanceId, bindingId]);
      },
      confirmMobileComputerReview(path, thread, request, signal, current) {
        const approvals = mobile.approvals;
        return (
          approvals?.confirmComputerReview(
            path,
            thread,
            request.title,
            request.message,
            AbortSignal.any([signal, catalogOwner.signal]),
            () => mobile.approvals === approvals && current(),
          ) ?? Promise.resolve(false)
        );
      },
      confirmDesktopAction(request, signal) {
        return (options?.confirmDesktopAction ?? confirmDesktopAction)(
          request,
          AbortSignal.any([signal, catalogOwner.signal]),
        );
      },
      worktreeRecovery,
      onDesktopCatalogChanged: catalogChanged,
      onDetachedReviewEvent(message) {
        publishReview(message);
        options?.onDetachedReviewEvent?.(message);
      },
      onSideChatProgress(message): void {
        rpc.send.sideChatProgress(message);
      },
      artifactReceipts: createArtifactReceipts(
        join(Utils.paths.userData, "generated-artifact-receipts.sqlite"),
      ),
      attachmentDirectory: join(Utils.paths.userData, "composer-attachments"),
    },
    (message): void => {
      const snapshot = activityIndex.observe(message);
      if (snapshot) {
        try {
          rpc.send.activitySnapshot(snapshot);
        } catch {
          /* The next renderer reads the current snapshot. */
        }
      }
      if (message.sideChat) {
        mobile.observeChats(message);
        return;
      }
      mobile.observeStatus(message);
      pets.observe(message);
      if (
        message.event.type === "turn" ||
        message.event.type === "completed" ||
        message.event.type === "interrupted" ||
        message.event.type === "error"
      )
        tray?.scheduleRefresh();
      mobile.observeChats(message);
      rpc.send.conversationEvent(message);
      notices.observe(message, notificationFocused);
      plans.observe(message);
    },
    store,
    join(Utils.paths.userData, "local-chats"),
    confirmGitUnstage,
    undefined,
    confirmBoundedGitMutation,
    composerHandles,
    undefined,
    worktreeLocation.resolveParent,
  );
  const isWindows = process.platform === "win32";
  const startupPath = workspace.getWorkspace()?.path;
  const resources = resourceManager(
    Utils.paths.userData,
    () => workspace.getWorkspace()?.path,
    catalogOwner.signal,
    binary,
  );
  const exchange = codexProjectExchange(
    store,
    binary,
    catalogOwner.signal,
    join(Utils.paths.userData, "local-chats"),
    catalogChanged,
  );
  function notifyOtherViews(settings: ReturnType<typeof providers.settings>, switched: boolean) {
    if (switched) {
      inbound.stop();
      computerSessionGrants.clear();
      startupModels.invalidate();
      publishResources();
    }
    publishProvider({ settings, switched }, notifyProvider);
    return settings;
  }
  const startupModels = createStartupModelCatalog(
    startupPath,
    binary,
    cli.selected,
    catalogOwner.signal,
  );
  const inbound = inboundAgentRequests(
    workspace,
    catalogOwner.signal,
    () => !closing && !backgrounded,
    (text) => Utils.clipboardWriteText(text),
    (text, signal, name) =>
      name ? askInbound(name, text, signal) : Promise.resolve("deny" as const),
    binary,
    Utils.paths.userData,
  );
  const rpc = BrowserView.defineRPC<DesktopRPC>({
    handlers: {
      requests: {
        ...chatRequests(workspace, join(Utils.paths.userData, "attachment-spool")),
        getActivitySnapshot: activityIndex.snapshot,
        inboundAgent: inbound.request,
        ...agentRequests,
        ...agentDiagnosticsRequests({
          owner: diagnosticsOwner,
          available: () => !closing && !backgrounded,
          pickDirectory: () =>
            Utils.openFileDialog({
              canChooseDirectory: true,
              canChooseFiles: false,
              allowsMultipleSelection: false,
            }),
        }),
        ...navigationRequests(workspace, plans, catalogChanged),
        ...projectsRequests(workspace),
        ...integrationsRequests(workspace),
        ...wallpaperThemeRequests(
          themeDirectory,
          (types) =>
            Utils.openFileDialog({
              canChooseDirectory: false,
              canChooseFiles: true,
              allowsMultipleSelection: false,
              allowedFileTypes: types,
            }),
          (): Promise<string[]> => projectPicker?.pick() ?? fallbackPicker(),
        ),
        importDesktopPet: async () => {
          const [path] = await Utils.openFileDialog({
            canChooseDirectory: false,
            canChooseFiles: true,
            allowsMultipleSelection: false,
            allowedFileTypes: "json,png,webp",
          });
          return path ? pets.controller.importFile(path) : pets.controller.settings();
        },
        getDesktopPetSettings: pets.controller.settings,
        getDesktopPetPreview: ({ key }) => pets.controller.preview(key),
        setDesktopPetSettings: pets.controller.set,
        toggleDesktopPet: pets.controller.toggle,
        getWindowChromeState: (): WindowChromeState => ({
          custom: isWindows,
          maximized: window.isMaximized(),
        }),
        rendererReady(params) {
          startup?.ready(params?.attempt);
        },
        minimizeWindow(): void {
          window.minimize();
        },
        toggleMaximizeWindow(): void {
          if (window.isMaximized()) window.unmaximize();
          else window.maximize();
        },
        closeWindow(): void {
          window.requestClose();
        },
        getUsageStatistics: stats.summary,
        setUsagePricing: stats.setPricing,
        getDesktopNotificationPreferences: notices.preferences,
        setDesktopNotificationPreferences: notices.set,
        getDesktopNotices: notices.entries,
        takeDesktopNoticeActivation(preferences) {
          if (process.platform !== "win32") return null;
          tray?.updatePreferences(preferences);
          if (desktopActivation) {
            const route = desktopActivation;
            desktopActivation = null;
            return route;
          }
          const id = takeNoticeActivation();
          return id ? notices.resolve(id) : null;
        },
        setNotificationWindowFocus({ focused }) {
          notificationFocused = !backgrounded && focused === true;
        },
        desktopPetThreadMuted({ workspacePath, threadId, muted }) {
          if (
            typeof workspacePath !== "string" ||
            workspacePath.length > 1024 ||
            !workspacePath ||
            typeof threadId !== "string" ||
            threadId.length > 256 ||
            !threadId ||
            (muted !== undefined && typeof muted !== "boolean")
          )
            throw new Error("无效的会话通知设置。");
          return pets.setMuted({ workspacePath, threadId }, muted);
        },
        listCodexProjects: exchange.list,
        changeCodexProject: exchange.change,
        ...cloneRequests(
          catalogOwner.signal,
          (): Promise<string[]> => projectPicker?.pick() ?? fallbackPicker(),
          confirmDesktopAction,
          store,
          catalogChanged,
        ),
        searchChatBodies,
        ...resourceRequests(workspace, resources, () => publishResources(notifyResources)),
        ...providerRequests(
          workspace,
          providers,
          binary,
          catalogOwner.signal,
          confirmDesktopAction,
          notifyOtherViews,
          (url) => Utils.openExternal(url),
        ),
        async listComposerModels(params) {
          if (params?.recover === true) {
            const selected = workspace.getWorkspace();
            if (params.workspacePath !== selected?.path) throw new Error("项目已切换。");
            const catalog = await startupModels.recover(
              selected?.kind === "projectless" ? undefined : selected?.path,
            );
            if (workspace.getWorkspace() !== selected) throw new Error("项目已切换。");
            return catalog;
          }
          const startup = startupModels.forDesktop(params?.workspacePath, params?.startup === true);
          if (startup) return startup;
          return params?.workspacePath === undefined
            ? startupModels.fetchDefault()
            : workspace.listComposerCatalog({ workspacePath: params.workspacePath });
        },
        adoptWorktreeForRecovery: worktreeRecovery.adopt,
        getWorktreeRecovery: worktreeRecovery.state,
        setWorktreeRecovery: worktreeRecovery.setPolicy,
        collectOldWorktrees: worktreeRecovery.collect,
        restoreWorktreeSnapshot: ({ id }) => worktreeRecovery.restore(id),
        getWorktreeLocation: worktreeLocation.read,
        chooseWorktreeLocation: worktreeLocation.choose,
        getProjectlessDirectory: directories.read,
        chooseProjectlessDirectory: directories.choose,
        getConfirmWindowClose: windowClose.read,
        setConfirmWindowClose: (params) => windowClose.set(params),
        setEngineOverride: async (params) => {
          const result = engineOverrides.set(params);
          publishResources();
          return result;
        },
        getFullAccessAvailability: fullAccessPolicy.read,
        setFullAccessAvailability: async (params) => {
          const result = fullAccessPolicy.set(params);
          publishResources();
          return result;
        },
        getDefaultEnvironment: () => environmentDefaults.readDefaults(),
        saveDefaultEnvironment: ({ config }) => environmentDefaults.saveDefaults(config),
        ...browserRequests(
          linkBrowser,
          (): number => window.id,
          (state): void => {
            rpc.send.browserTabChanged(state);
          },
        ),
        manageArchivedStorage,
        manageComputerStorage: computerFiles.manage,
        getDeviceStorage,
        clearSidebarCache: ({ version }) => store.clearSidebarCache(version),
        listWorkspaceHooks: (params) => workspace.listWorkspaceHooks(params, catalogOwner.signal),
        getEffectivePolicy: (params) => workspace.getEffectivePolicy(params, catalogOwner.signal),
        readNativeMemory: (params) => workspace.readNativeMemory(params, catalogOwner.signal),
        revealUserCodexConfig: () => revealUserConfig(Utils.showItemInFolder),
        async revealLocalLocation({ path }) {
          const local = localLocation(path);
          if (process.platform !== "win32" || !local) throw Error("不是有效的本机路径。");
          const actual = await realpath(local).catch(() => undefined);
          if (!actual || actual.toLowerCase() !== local.toLowerCase())
            throw Error("找不到本机路径。");
          const entry = await lstat(local);
          if (entry.isFile()) {
            Utils.showItemInFolder(local);
            return;
          }
          if (!entry.isDirectory() || !Utils.openPath(local)) throw Error("无法打开文件夹。");
        },
        async revealProjectFile({ workspacePath, relativePath }) {
          const selected = workspace.getWorkspace();
          if (!selected || selected.kind === "projectless" || selected.path !== workspacePath)
            throw new Error("项目已切换，请重新打开文件。");
          const file = await workspace.getProjectFileEntry({ workspacePath, path: relativePath });
          if (workspace.getWorkspace()?.path !== selected.path)
            throw new Error("项目已切换，请重新打开文件。");
          Utils.showItemInFolder(join(selected.path, file.path));
        },
        diagnoseCodexCli: cli.diagnose,
        chooseCodexCliPath: cli.choose,
        appUpdate: (command) => appUpdates.request(command),
        getCliUpdateState: cli.readUpdate,
        checkCliUpdate: cli.update,
        useSystemCli: cli.useSystem,
        setCliAutoUpdate: cli.setAutoUpdate,
        ...pairingRequests(mobile.pairing, () => computerSessionGrants.revokeMobileDelegations()),
        async getSidebarProjectInfo({ workspacePath }) {
          const registeredChats = mergeThreads(
            store.projectThreads(workspacePath, { forNavigation: true }),
          ).threads.length;
          const folders = store.savedProjectSettings(workspacePath)?.sourceDirectories ?? [];
          for (const folder of [workspacePath, ...folders]) {
            const repository = await projectRepositoryLabel(folder).catch(() => null);
            if (repository) return { repository, registeredChats };
          }
          return { repository: null, registeredChats };
        },
        updateProjectSourceDirectories(params) {
          const result = workspace.updateProjectSourceDirectories(params);
          catalogChanged(params.workspacePath);
          return result;
        },
        async removeSavedProject(params) {
          const result = await workspace.removeSavedProject(params);
          catalogChanged(params.workspacePath);
          return result;
        },
        listComputerTaskGrants: () => ({
          rows: [...computerSessionGrants.list(), ...store.computerTaskGrants.list().rows],
        }),
        revokeComputerTaskGrant: (input) =>
          computerSessionGrants.revoke(input) || store.computerTaskGrants.revoke(input),
        promoteComputerTaskGrant: (input) => store.computerTaskGrants.promoteCapability(input),
        getActiveComputerTask: () => scopedComputer.activeTask(),
        stopActiveComputerTask: (input) => scopedComputer.stopTask(input),
        getScopedComputerEnabled: scopedComputer.enabled,
        getDailyChromeProfileSettings: () => computerSettings.get(),
        setDailyChromeProfile: (input) => computerSettings.set(input),
        async setScopedComputerEnabled(input) {
          if (input?.enabled === false) {
            computerSessionGrants.clear();
            void disconnectChromeTab().catch(() => {});
          }
          const enabled = await scopedComputer.set(input);
          publishScopedComputer(enabled);
          return enabled;
        },
        manageChromeTab: chromeTab.manage,
        manageChromiumBridge: chromiumBridge.manage,
        listPluginGrants: ({ workspacePath, threadId }) =>
          store.pluginGrants(workspacePath, threadId).list(),
        revokePluginGrant: ({ workspacePath, threadId, id }) => {
          store.pluginGrants(workspacePath, threadId).revoke(id);
          return null;
        },
        async openThreadWindow({ workspacePath, threadId }) {
          const local = store.projectThreads(workspacePath, { forNavigation: true });
          rejectArchivedRoute(local, threadId);
          const turns = await readProjectThreadPreview(
            workspacePath,
            binary,
            catalogOwner.signal,
            threadId,
            local.threads.some((row) => row.id === threadId),
          );
          rejectArchivedRoute(
            store.projectThreads(workspacePath, { forNavigation: true }),
            threadId,
          );
          const title =
            local.overrides?.find((row) => row.id === threadId)?.title ??
            local.threads.find((row) => row.id === threadId)?.title ??
            "会话记录";
          const reader = new BrowserWindow({
            title: title + " · CodexBun",
            html: transcriptDocument(title, turns),
            sandbox: true,
          });
          reader.webview.setNavigationRules(["^*"]);
        },
        steerTurn: (params) => workspace.steerTurn(params),
      } satisfies DesktopRequests,
    },
  });
  mobile.attach({
    readCollaborators: (workspacePath, parentThreadId) => peek({ workspacePath, parentThreadId }),
    workspace,
    store,
    composerHandles,
    binary,
    signal: catalogOwner.signal,
    userData: Utils.paths.userData,
    fullAccessAvailable: fullAccessPolicy.available,
    readThreadPermission: async (workspacePath, threadId) =>
      (await rpc.request.readThreadPermission(
        { workspacePath, threadId },
        { maxRequestTime: 1500 },
      )) ?? undefined,
    publish: (message) => rpc.send.conversationEvent(message),
    loadModels: () => startupModels.forMobile(() => workspace.getWorkspace()?.path),
    catalogChanged,
    notificationPreferences: notices.preferences,
    desktopFocused: () => notificationFocused,
    readExecutionObserver: diagnostics.readExecutionObserver,
  });
  const page = "views://mainview/index.html";
  const navigationRules = ["^*", page];

  if (isWindows) {
    // Electrobun creates this directory through Windows Shell on the window thread.
    try {
      await mkdir(join(Utils.paths.userData, "WebView2", "Partitions", "default"), {
        recursive: true,
      });
    } catch (error) {
      console.warn("Could not prepare the default WebView2 profile directory", error);
    }
  }

  const window = new BrowserWindow({
    url: page,
    title: "CodexBun",
    renderer: "native",
    hidden: isWindows,
    // Keep the resize frame without rendering a second caption.
    titleBarStyle: isWindows ? "hiddenInset" : "default",
    // The Windows core converts this logical frame to physical pixels at the monitor DPI.
    frame: isWindows
      ? windowsStartupFrame(Screen.getPrimaryDisplay().workArea)
      : { x: 48, y: 32, width: 1200, height: 800 },
    rpc,
  });
  if (isWindows) {
    // Electrobun embeds the launcher icon but leaves the Windows HWND icon unset.
    void import("../../platform/windows/windowIcon.ts")
      .then(({ setWindowsWindowIcon }) => setWindowsWindowIcon(window))
      .catch((error: unknown) => console.warn("Could not set the Windows window icon", error));
  }
  // Apply navigation rules explicitly after native view creation.
  window.webview.setNavigationRules(navigationRules);
  const notifyCatalog = (event: DesktopCatalogChanged) => rpc.send.desktopCatalogChanged(event);
  function notifyProvider(event: import("@shared/settings/providerSettings.ts").ProviderChange) {
    if (event.switched) {
      inbound.stop();
      computerSessionGrants.clear();
      startupModels.invalidate();
    }
    rpc.send.desktopProviderChanged(event);
  }
  const unsubscribeNotices = notices.subscribe((entry) => {
    try {
      rpc.send.desktopNoticeAdded(entry);
    } catch {
      /* A closing webview can no longer receive inbox updates. */
    }
  });
  const notifyReview = (event: DetachedReviewEvent) => rpc.send.conversationEvent(event);
  const notifyResources = () => rpc.send.desktopResourcesChanged(null);
  const unregisterWindowView = registerWindowView({
    catalog: notifyCatalog,
    provider: notifyProvider,
    review: notifyReview,
    resources: notifyResources,
    scopedComputer: (enabled) => rpc.send.scopedComputerChanged({ enabled }),
  });
  mobile.startService();
  function restoreMainWindow() {
    if (closing || (startup && !startup.canRestore())) return;
    windowClose.cancelPending();
    backgrounded = false;
    if (window.isMinimized()) window.unminimize();
    window.show();
    window.activate();
  }
  if (isWindows) {
    tray = attachWorkspaceTray(
      new Tray({
        title: "CodexBun",
        image: "views://mainview/app.ico",
        template: false,
        width: 20,
        height: 20,
      }),
      {
        isClosing: () => closing,
        activeRoutes: pets.activeRoutes,
        readChats: () => workspace.listChatDirectory({ discover: false }),
        restoreWindow: restoreMainWindow,
        activateDesktop,
        quit,
      },
    );
  }
  const unsubscribeDiagnostics = diagnostics.subscribe(() => {
    if (!closing) rpc.send.agentDiagnosticsChanged(diagnostics.status());
  });
  const shutdown = onceOnClose(async () => {
    closing = true;
    windowClose.cancelPending();
    clearTimeout(maintenance);
    await drainWindowResources({
      unsubscribeDiagnostics,
      cancelExport: () => diagnostics.cancelExport(diagnosticsOwner),
      trayRefresh: () => tray?.cancelRefresh(),
      appUpdates: () => appUpdates.close(),
      startup: () => startup?.close(),
      stopWorktrees: () => worktreeSchedule.stop(),
      cli: () => cli.close(),
      computerSessionGrants: () => computerSessionGrants.close(),
      scopedComputer: () => scopedComputer.close(),
      disconnectChromeTab,
      unregisterWindowView,
      tray: () => tray?.remove(),
      diagnostics: () => diagnostics.drainExport(diagnosticsOwner),
      unsubscribeNotices,
      mobileService: mobile.stopService,
      catalog: () => catalogOwner.abort(),
      resourceReads: () => resources.drainReads(),
      resourceToggles: () => resources.drainToggles(),
      installer: () => installerProvisioning,
      browser: () => linkBrowser.dispose(),
      mobile: mobile.close,
      projectPicker: () => projectPicker?.close(),
      workspace: () => workspace.close(),
      startupModels: startupModels.drain,
      pets: () => pets.close(),
      worktrees: worktreeSchedule.drain,
    });
    try {
      stats.close();
    } catch (error) {
      console.warn("Could not close usage store", error);
    }
    shutdownComplete = true;
  });
  function quit() {
    if (!closing) void shutdown().then(() => Utils.quit());
  }
  window.on("will-close", (event) => {
    // Veto user close only until the native quit/close handoff.
    if (shutdownComplete) return;
    (event as { response: { allow: boolean } }).response = { allow: false };
    if (closing || backgrounded) return;
    windowClose.request(() => {
      if (closing || backgrounded) return;
      if (tray?.visible()) {
        notificationFocused = false;
        backgrounded = true;
        inbound.stop();
        window.hide();
      } else {
        void shutdown().then(() => window.close());
      }
    });
  });
  window.on("close", () => {
    if (!closing) void shutdown();
  });
  if (isWindows) {
    startup = startWindowStartup({
      show() {
        window.show();
        scheduleMaintenance();
      },
      reload(attempt) {
        const retryPage = page + "?startupAttempt=" + attempt;
        window.webview.setNavigationRules([...navigationRules, retryPage]);
        window.webview.loadURL(retryPage);
      },
      async confirmRetry() {
        const { response } = await Utils.showMessageBox({
          type: "warning",
          title: "CodexBun",
          message: "工作台暂未启动。",
          detail: "可以重试加载，或退出 CodexBun。",
          buttons: ["重试", "退出"],
          defaultId: 0,
          cancelId: 1,
        });
        return response === 0;
      },
      quit,
    });
  }
  if (!isWindows) scheduleMaintenance();
  return Object.assign(window, {
    restoreMainWindow,
    sendMessage: workspace.sendMessage,
    pruneUnusedCliVersions: cli.pruneUnused,
    prepareInstallerSelection() {
      if (installerProvisioning || closing || sdk.BuildConfig.getSync().channel !== "stable")
        return;
      const report = (body: string) => {
        if (closing) return;
        const preferences = notices.preferences();
        Utils.showNotification({
          title: "CodexBun · 可选组件",
          body,
          silent: !preferences.enabled || !preferences.sound,
        });
      };
      installerProvisioning = provisionInstallerComponents({
        localAppData: process.env.LOCALAPPDATA,
        userData: Utils.paths.userData,
        binary,
        signal: catalogOwner.signal,
        report(body, pluginsInstalled) {
          if (pluginsInstalled) {
            publishResources();
          }
          report(body);
        },
      }).catch(() => report("暂时无法读取或保存安装记录。可在设置或插件市场重试。"));
    },
  });
}
