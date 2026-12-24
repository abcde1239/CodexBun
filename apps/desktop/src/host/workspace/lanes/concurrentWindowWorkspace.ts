import type {
  LoadedExecutionTarget,
  ReadLoadedExecution,
} from "../../orchestration/execution/executionRecord.ts";
import { createWindowRequestIds } from "../turns/windowRequestIds.ts";
import { onceOnClose, releaseResources } from "../../platform/storage/resourceCleanup.ts";
import { createComposerResourceHandles } from "../../codex/resources/composerResources.ts";
import { realpathSync } from "node:fs";
import { overlapsScratch } from "../localChat/localScratch.ts";
import { createSideChat } from "../sidechat/controller.ts";
import { createDetachedReviews } from "../reviews/detachedReviews.ts";
import { createWindowWorkspace } from "../createWindowWorkspace.ts";
import { createHistoryConnections } from "../../codex/client/historyConnections.ts";
import { createThreadCatalog, createWindowThreadScans } from "../threads/threadCatalog.ts";
import {
  busyMessage,
  createWindowLanes,
  sameRoute,
  staleTurnMessage,
  type Lane,
  type WindowWorkspace,
} from "./windowLanes.ts";

import { createProjectChecks } from "../checks/checkEvidence.ts";
import { readProjectCheckHistory } from "../checks/projectCheckHistory.ts";

type ReadCheckHistory =
  typeof import("../../codex/threads/projectThreads.ts").readProjectThreadHistory;

export function createConcurrentWindowWorkspace(
  ...args: Parameters<typeof createWindowWorkspace>
): Omit<WindowWorkspace, "concurrency"> & {
  readProjectCheckHistory: ReadCheckHistory;
  readLoadedExecution: ReadLoadedExecution;
} {
  const [
    pickDirectory,
    options,
    publish,
    store,
    scratchBase,
    confirmGitUnstage,
    launchCodexThread,
    confirmBoundedGitMutation,
    providedComposerHandles,
    sharedSideChat,
    resolveWorktreeParent,
  ] = args;
  const projectChecks = options?.projectChecks ?? createProjectChecks();
  const readCheckHistory: ReadCheckHistory = (...request) =>
    readProjectCheckHistory(projectChecks, ...request);
  const conversationOptions = options ?? {
    binary: process.env.CODEXBUN_CODEX_BINARY,
    onEvent: () => {},
  };
  if (!store) {
    const [, , ...rest] = args;
    const host = createWindowWorkspace(
      pickDirectory,
      { ...conversationOptions, projectChecks },
      ...rest,
    );
    return {
      ...host,
      readLoadedExecution: host.concurrency.readLoadedExecution,
      readProjectCheckHistory: readCheckHistory,
    };
  }
  const index = store;
  const composerHandles = providedComposerHandles ?? createComposerResourceHandles();
  const historyConnections = conversationOptions.historyConnections ?? createHistoryConnections();
  // Not every desktop event includes a thread ID (notably errors). Do not issue
  // the same request ID to two lanes, including queued requests.
  const requestIds = conversationOptions.requestIds ?? createWindowRequestIds();
  let closed = false;
  let navigating = false;
  let foregroundEpoch = 0;
  let foregroundEffects = 0;
  let pendingPicker: ReturnType<WindowWorkspace["selectWorkspace"]> | undefined;
  const sidebarReads = new AbortController();
  const windowThreadScans = createWindowThreadScans(conversationOptions.binary);
  const sidebarCatalog = createThreadCatalog(
    () => {
      assertOpen();
      return index;
    },
    conversationOptions.binary,
    sidebarReads.signal,
    windowThreadScans,
  );
  const sideChat =
    sharedSideChat ??
    createSideChat({
      binary: conversationOptions.binary,
      onUsage: conversationOptions.onUsage,
      onFirstText: conversationOptions.onFirstText,
      readExecutionObserver: conversationOptions.readExecutionObserver,
      fullAccessAvailable: conversationOptions.fullAccessAvailable,
      readEngineOverrides: conversationOptions.readEngineOverrides,
      artifactReceipts: conversationOptions.artifactReceipts,
      attachmentDirectory: conversationOptions.attachmentDirectory,
      publish,
      onProgress(message) {
        if (!closed && lanes.selected.host.getWorkspace()?.path === message.workspacePath)
          conversationOptions.onSideChatProgress?.(message);
      },
    });
  const reviews =
    conversationOptions.detachedReviews ??
    createDetachedReviews({
      binary: conversationOptions.binary,
      onUsage: conversationOptions.onUsage,
      publish: conversationOptions.onDetachedReviewEvent,
      catalogChanged: conversationOptions.onDesktopCatalogChanged,
      worktreeRecovery: conversationOptions.worktreeRecovery,
    });
  const lanes = createWindowLanes({
    index,
    conversationOptions: { ...conversationOptions, projectChecks, sidebarCatalog },
    historyConnections,
    windowThreadScans,
    requestIds,
    reviews,
    publish,
    scratchBase,
    confirmGitUnstage,
    launchCodexThread,
    confirmBoundedGitMutation,
    composerHandles,
    sideChat,
    resolveWorktreeParent,
    windowState: {
      assertOpen,
      closed: () => closed,
      navigating: () => navigating,
      epoch: () => foregroundEpoch,
    },
  });
  const {
    retained,
    pinnedCatalog,
    makeLane,
    retire,
    selectLane,
    mobileLane,
    releaseIdleMobileLane,
    assertRoutable,
    markMobileTurnStarted,
    activeLane,
    turnLane,
    threadLane,
  } = lanes;

  function assertOpen() {
    if (closed) throw new Error("窗口已关闭。");
  }

  function foreground() {
    assertOpen();
    if (navigating) throw new Error(busyMessage);
    return lanes.selected;
  }

  async function navigate<T>(action: (source: Lane) => Promise<T>): Promise<T> {
    const source = foreground();
    const previousProject = source.host.getWorkspace()?.path;
    const { locked, busy, owner } = source.host.concurrency.state();
    if (locked || foregroundEffects) throw new Error(busyMessage);
    if (busy) {
      // Do not detach startup, resume, a FIFO reservation before its turn is
      // identified, or a request-less send.
      if (!owner?.requestId || !owner.turnId || !owner.detachable) throw new Error(busyMessage);
      const live = owner.projectless ? undefined : index.projectThreads(owner.workspacePath);
      if ((live ? live.activeThreadId : source.host.concurrency.localThreadId()) !== owner.threadId)
        throw new Error(staleTurnMessage);
      source.pin = {
        workspacePath: owner.workspacePath,
        threadId: owner.threadId,
        discovered: !!live && !live.threads.some((row) => row.id === owner.threadId),
      };
    }
    // Install the pin before any asynchronous validation or route write. The
    // original turn and its FIFO may advance during either operation.
    navigating = true;
    foregroundEpoch++;
    try {
      const result = await action(source);
      if (lanes.selected.host.getWorkspace()?.path !== previousProject) {
        try {
          await sideChat.reset();
        } catch (error) {
          console.warn("已切换项目，但未能清理此前项目的侧聊。", error);
        }
      }
      return result;
    } finally {
      if (lanes.selected === source) source.pin = undefined;
      navigating = false;
    }
  }

  async function useLane<T>(source: Lane, open: (lane: Lane) => Promise<T>, replaceIdle = false) {
    assertOpen();
    if (!source.pin && (!replaceIdle || lanes.atCapacity())) return open(source);
    if (lanes.atCapacity()) throw new Error("后台会话已达上限，请等待会话结束或切换到已有会话。");
    const next = makeLane(false);
    try {
      const result = await open(next);
      assertOpen();
      selectLane(next);
      return result;
    } catch (error) {
      void retire(next).catch(() => {});
      throw error;
    }
  }

  async function openRoute(
    source: Lane,
    { workspacePath, threadId }: Parameters<WindowWorkspace["openSavedProject"]>[0],
  ) {
    assertOpen();
    const live = index.projectThreads(workspacePath, { forNavigation: true });
    if (threadId != null && (typeof threadId !== "string" || !threadId.trim()))
      throw new Error("未知的项目会话。");
    const id = threadId === undefined ? live.activeThreadId : threadId;
    if (sameRoute(source.pin, workspacePath, id)) throw new Error(busyMessage);
    const next = retained(workspacePath, id);
    if (next?.pin) {
      assertRoutable(next);
      const workspace = next.host.getWorkspace();
      if (!workspace || workspace.kind === "projectless" || workspace.path !== workspacePath)
        throw new Error(staleTurnMessage);
      pinnedCatalog(next.pin, live);
      // The pinned ID came from this lane's verified live Conversation, not the
      // caller or a list row. Do not open a second transport to reselect it.
      next.host.concurrency.refreshSelectedProjectSettings();
      index.commitRoute(workspacePath, live.activeThreadId, next.pin.threadId, next.pin.discovered);
      selectLane(next);
      return workspace;
    }
    // An idle lane can still be draining model/resource discovery or its last engine.
    // Open the destination independently; selectLane retires the source in the background.
    // At capacity, reuse the idle lane and retain the existing bounded cleanup behavior.
    const current = source.host.getWorkspace();
    return useLane(
      source,
      (lane) => lane.host.openSavedProject({ workspacePath, threadId: id }),
      Boolean(current && current.path !== workspacePath),
    );
  }

  function forward<A extends unknown[], R>(method: (host: WindowWorkspace) => (...params: A) => R) {
    return (...params: A): R => {
      const epoch = foregroundEpoch;
      const result = method(foreground().host)(...params);
      if (!(result instanceof Promise)) return result;
      return result.then((value) => {
        if (closed || epoch !== foregroundEpoch)
          throw new Error("项目已切换，请重新打开项目工具。");
        return value;
      }) as R;
    };
  }

  function existingMobileChildLane(workspacePath: string, parentThreadId: string) {
    assertOpen();
    // Unlike a mobile send, a child observation never allocates or resumes a lane.
    const pinned = retained(workspacePath, parentThreadId);
    if (pinned) {
      assertRoutable(pinned);
      const workspace = pinned.host.getWorkspace();
      if (workspace?.path === workspacePath && workspace.kind !== "projectless") return pinned;
      return;
    }
    const lane = lanes.selected;
    if (navigating || lane.closing) return;
    try {
      const displayed = lane.host.mobileSelection();
      if (displayed.path === workspacePath && displayed.id === parentThreadId) return lane;
    } catch {
      // The foreground has no current project conversation.
    }
  }

  async function foregroundEffect<T>(action: (host: WindowWorkspace) => Promise<T>) {
    const { host } = foreground();
    foregroundEffects++;
    try {
      return await action(host);
    } finally {
      foregroundEffects--;
    }
  }

  return {
    readProjectCheckHistory: readCheckHistory,
    getWorkspace: () => lanes.selected.host.getWorkspace(),
    mobileSelection: () => foreground().host.mobileSelection(),
    getRegisteredGitWorktrees: forward((host) => host.getRegisteredGitWorktrees),
    openRegisteredGitWorktree: (request) =>
      navigate(async (source) => {
        const workspacePath = await source.host.concurrency.verifyRegisteredGitWorktree(request);
        return openRoute(source, { workspacePath });
      }),
    getLocalChatWorktreeOptions: forward((host) => host.getLocalChatWorktreeOptions),
    archiveManagedWorktree: (request) =>
      foregroundEffect((host) => host.archiveManagedWorktree(request)),
    async createManagedWorktree(request) {
      const { host } = foreground();
      if (lanes.hasProjectPin(request?.workspacePath))
        throw new Error("该项目有后台回合正在运行，暂不能创建工作树。");
      return foregroundEffect(() => host.createManagedWorktree(request));
    },
    createLocalChatWorktree: (request) =>
      navigate(async (source) => {
        // Creating a worktree is a Git write, not a navigation that may detach a turn.
        if (lanes.hasProjectPin(request?.workspacePath))
          throw new Error("该项目有正在运行的回合，暂不能创建工作树。");
        const target = await source.host.createLocalChatWorktree(request);
        if (!target) return null;
        try {
          const workspace = await openRoute(source, {
            workspacePath: target.workspace.path,
            threadId: null,
          });
          return { ...target, workspace };
        } catch (cause) {
          throw new Error(
            `已创建并登记工作树，但未打开新聊天。请从项目列表打开：${target.workspace.path}`,
            {
              cause,
            },
          );
        }
      }),
    startLocalChat: (params) =>
      navigate(async (source) => {
        if (params && Object.keys(params).length === 1 && typeof params.threadId === "string") {
          const match = lanes.localThread(params.threadId);
          if (match) {
            const target = match.host.getWorkspace()!;
            if (match.host.concurrency.localThreadId() !== params.threadId)
              throw new Error(staleTurnMessage);
            if (match !== source) selectLane(match);
            return target;
          }
        }
        return useLane(source, (lane) => lane.host.startLocalChat(params));
      }),
    listWorkspaceHooks: forward((host) => host.listWorkspaceHooks),
    getEffectivePolicy: forward((host) => host.getEffectivePolicy),
    readNativeMemory: forward((host) => host.readNativeMemory),
    getMainChatPermissionModes: forward((host) => host.getMainChatPermissionModes),
    diagnoseAutoReviewPrerequisites: forward((host) => host.diagnoseAutoReviewPrerequisites),
    readLoadedExecution(target: LoadedExecutionTarget) {
      if (closed) return;
      // A timeline read must never allocate or reopen a lane.
      const lane =
        retained(target.workspacePath, target.threadId) ??
        (navigating ? undefined : lanes.selected);
      if (!lane || lane.closing) return;
      return lane.host.concurrency.readLoadedExecution(target);
    },
    async listMobileResources(request, threadId) {
      const lane = mobileLane(request.workspacePath, threadId);
      lane.mobileReaders++;
      try {
        return await lane.host.listComposerResources(request);
      } finally {
        lane.mobileReaders--;
        releaseIdleMobileLane(lane);
      }
    },
    listComposerResources: forward((host) => host.listComposerResources),
    readComposerResourceTarget: forward((host) => host.readComposerResourceTarget),
    listMcpDirectory: forward((host) => host.listMcpDirectory),
    listComposerCatalog: forward((host) => host.listComposerCatalog),
    listComposerModels: forward((host) => host.listComposerModels),
    getPlanModeAvailability: forward((host) => host.getPlanModeAvailability),
    listAttachedThreads: forward((host) => host.listAttachedThreads),
    readAttachedThread: forward((host) => host.readAttachedThread),
    async sendSideChat(request) {
      // Switching the selected main thread within the project does not invalidate this receipt.
      const result = await foreground().host.sendSideChat(request);
      if (closed || lanes.selected.host.getWorkspace()?.path !== request.workspacePath)
        throw new Error("侧聊项目已切换。");
      return result;
    },
    async resetSideChat(request) {
      await foreground().host.resetSideChat(request);
    },
    getProjectDirectory: forward((host) => host.getProjectDirectory.bind(host)),
    getProjectFile: forward((host) => host.getProjectFile),
    getProjectFileEntry: forward((host) => host.getProjectFileEntry),
    getViewedImage: forward((host) => host.getViewedImage),
    getHistoricalUserImage: forward((host) => host.getHistoricalUserImage),
    getHistoricalDocument: forward((host) => host.getHistoricalDocument),
    openMcpResource: forward((host) => host.openMcpResource),
    closeMcpResource: forward((host) => host.closeMcpResource),
    callMcpAppTool: forward((host) => host.callMcpAppTool),
    readMcpAppResource: forward((host) => host.readMcpAppResource),
    mutateProjectFile: forward((host) => host.mutateProjectFile),
    searchProjectIndex: forward((host) => host.searchProjectIndex),
    createGitHubChat: forward((host) => host.createGitHubChat),
    saveProjectFile: forward((host) => host.saveProjectFile),
    openProjectFileInEditor: forward((host) => host.openProjectFileInEditor),
    generateGitHubPullRequest: forward((host) => host.generateGitHubPullRequest),
    cancelGitHubPullRequestGeneration: forward((host) => host.cancelGitHubPullRequestGeneration),
    getRepositoryState: forward((host) => host.getRepositoryState),
    startRepositoryAction: forward((host) => host.startRepositoryAction),
    getProjectOperation: forward((host) => host.getProjectOperation),
    cancelProjectOperation: forward((host) => host.cancelProjectOperation),
    listGitHubEntries: forward((host) => host.listGitHubEntries),
    getGitHubDetail: forward((host) => host.getGitHubDetail),
    listProjectEnvironmentFiles: forward((host) => host.listProjectEnvironmentFiles),
    previewEnvironmentFile: forward((host) => host.previewEnvironmentFile),
    getProjectEnvironment: forward((host) => host.getProjectEnvironment),
    saveProjectEnvironment: forward((host) => host.saveProjectEnvironment),
    runEnvironmentAction: forward((host) => host.runEnvironmentAction),
    readProjectTerminal: forward((host) => host.readProjectTerminal.bind(host)),
    writeProjectTerminal: forward((host) => host.writeProjectTerminal.bind(host)),
    resizeProjectTerminal: forward((host) => host.resizeProjectTerminal.bind(host)),
    closeProjectTerminal: forward((host) => host.closeProjectTerminal.bind(host)),
    openProjectTerminal: (request) => foregroundEffect((host) => host.openProjectTerminal(request)),
    getGitWorktreeStatus: forward((host) => host.getGitWorktreeStatus.bind(host)),
    getGitWorktreeDiff: forward((host) => host.getGitWorktreeDiff),
    async runBoundedGitMutation(request) {
      const { host } = foreground();
      if (lanes.hasProjectPin(request?.workspacePath))
        throw new Error("该项目有后台回合正在运行，暂不能修改 Git 状态。");
      return foregroundEffect(() => host.runBoundedGitMutation(request));
    },
    async unstageGitFile(request) {
      const { host } = foreground();
      if (lanes.hasProjectPin(request?.workspacePath))
        throw new Error("该项目有后台回合正在运行，暂不能取消暂存。");
      return host.unstageGitFile(request);
    },
    getGitComparisonRefs: forward((host) => host.getGitComparisonRefs),
    getGitComparisonHistory: forward((host) => host.getGitComparisonHistory),
    getGitComparisonStats: forward((host) => host.getGitComparisonStats),
    getGitComparisonPatch: forward((host) => host.getGitComparisonPatch),
    listSavedProjects: forward((host) => host.listSavedProjects),
    listChatDirectory: forward((host) => host.listChatDirectory),
    listArchivedChats: forward((host) => host.listArchivedChats),
    setChatArchived(request) {
      if (request.archived && retained(request.workspacePath, request.threadId))
        throw new Error("请等待后台回合结束，再归档此会话。");
      return foreground().host.setChatArchived(request);
    },
    listSavedLocalChats: forward((host) => host.listSavedLocalChats),
    localChatTitle: forward((host) => host.localChatTitle),
    pickProjectSourceDirectory: (
      request: Parameters<WindowWorkspace["pickProjectSourceDirectory"]>[0],
    ) => foregroundEffect((host) => host.pickProjectSourceDirectory(request, pickDirectory)),
    updateProjectSourceDirectories: forward((host) => host.updateProjectSourceDirectories),
    removeSavedProject: (request: Parameters<WindowWorkspace["removeSavedProject"]>[0]) =>
      foregroundEffect((host) => host.removeSavedProject(request)),
    // Expanded sidebar groups address registered projects independently of the selected lane.
    getProjectThreads: ({ workspacePath }) =>
      sidebarCatalog.readProjectThreads(workspacePath, true),
    openInOfficialCodex: (request) =>
      foregroundEffect((host) => {
        if (retained(request?.workspacePath, request?.threadId))
          throw new Error("此会话仍在后台运行，暂不能在 Codex 中继续。");
        return host.openInOfficialCodex(request);
      }),
    openSavedProject: (request) => navigate((source) => openRoute(source, request)),
    verifyHistoryOutput: forward((host) => host.verifyHistoryOutput),
    getThreadOccupancy: forward((host) => host.getThreadOccupancy),
    getSelectedRouteCatalog: forward((host) => host.getSelectedRouteCatalog),
    getStagedRouteSnapshot: forward((host) => host.getStagedRouteSnapshot),
    getConversationSnapshot: forward((host) => host.getConversationSnapshot),
    getConversationHistory: forward((host) => host.getConversationHistory),
    async peekWorkspaceThread(request) {
      const host =
        request?.kind === "cancel" ? threadLane(request.owner) : turnLane(request?.owner);
      return host.peekWorkspaceThread(request);
    },
    getWorkspaceThreadSnapshot: forward((host) => host.getWorkspaceThreadSnapshot),
    bindExternalChildren: forward((host) => host.bindExternalChildren),
    async readMobileChildren(request, signal) {
      signal.throwIfAborted();
      const { workspacePath, parentThreadId } = request;
      const lane = existingMobileChildLane(workspacePath, parentThreadId);
      if (!lane) return [];
      const tasks = await lane.host.readMobileChildren(request, signal);
      signal.throwIfAborted();
      if (existingMobileChildLane(workspacePath, parentThreadId) !== lane)
        throw new Error("父会话已切换。");
      return tasks;
    },
    getChildTasks: forward((host) => host.getChildTasks),
    stopChildTask: (request) => foregroundEffect((host) => host.stopChildTask(request)),
    listWorkspaceThreads: forward((host) => host.listWorkspaceThreads),
    activateWorkspaceThread: (request) =>
      navigate(async (source) => {
        const { workspacePath, threadId } = request;
        const current = source.host.getWorkspace();
        if (current?.path !== workspacePath || current.kind === "projectless")
          throw new Error("项目已切换，请重新选择会话。");
        if (threadId !== null && (typeof threadId !== "string" || !threadId.trim()))
          throw new Error("未知的项目会话。");
        if (threadId !== null && !source.pin && !retained(workspacePath, threadId))
          return source.host.activateWorkspaceThread(request);
        const threads = source.host.concurrency.describeThreads(workspacePath);
        await openRoute(source, request);
        return { ...threads, activeThreadId: threadId };
      }),
    archiveProjectChats: (request) => foregroundEffect((host) => host.archiveProjectChats(request)),
    runThreadCommand: (request) => foregroundEffect((host) => host.runThreadCommand(request)),
    editWorkspaceThread(request) {
      const { host } = foreground();
      if (request?.action?.kind === "archive" && retained(request.workspacePath, request.threadId))
        throw new Error("请等待后台回合结束，再归档此会话。");
      return host.editWorkspaceThread(request);
    },
    selectWorkspace(selection) {
      if (closed) return Promise.reject(new Error("窗口已关闭。"));
      if (pendingPicker) return pendingPicker;
      pendingPicker = navigate(async (source) => {
        const paths = await pickDirectory();
        assertOpen();
        const [path] = paths;
        if (!path || (selection?.threadId !== null && path === source.host.getWorkspace()?.path))
          return source.host.getWorkspace();
        if (selection?.threadId !== null) {
          const workspacePath = realpathSync.native(path);
          // A picker without a blank-route request follows the saved route. If
          // this project has a retained lane, resolve the exact ID before enrolling
          // or opening anything, including when the picker returned an alias.
          if (lanes.hasProjectPin(workspacePath, false)) {
            if (scratchBase && overlapsScratch(scratchBase, workspacePath))
              throw new Error("不能将本地聊天的私有目录作为项目。");
            const { activeThreadId } = index.projectThreads(workspacePath);
            if (sameRoute(source.pin, workspacePath, activeThreadId))
              return source.host.getWorkspace();
            return openRoute(source, { workspacePath, threadId: activeThreadId });
          }
        }
        return useLane(source, (lane) => lane.pick(paths, selection));
      }).finally(() => {
        pendingPicker = undefined;
      });
      return pendingPicker;
    },
    sendMessage: forward((host) => host.sendMessage),
    cancelComputerTask: forward((host) => host.cancelComputerTask),
    async interruptTurn(target) {
      const host = turnLane(target);
      const pin = lanes.pinFor(host);
      if (pin && host.getWorkspace()?.kind !== "projectless") pinnedCatalog(pin);
      return host.interruptTurn(target);
    },
    async steerTurn(target, mobileControlId) {
      return turnLane(target).steerTurn(target, mobileControlId);
    },
    queueMessage(input) {
      const host = turnLane(input);
      return host.queueMessage(input);
    },
    cancelQueuedMessage: (target) => threadLane(target).cancelQueuedMessage(target),
    listRecoveredQueue: forward((host) => host.listRecoveredQueue),
    removeRecoveredQueue: forward((host) => host.removeRecoveredQueue),
    editQueuedMessage: (target) => threadLane(target).editQueuedMessage(target),
    decideCommandApproval: (answer) =>
      sideChat.decide(answer, "command")
        ? { answered: true }
        : activeLane(answer).decideCommandApproval(answer),
    decideFileApproval: (answer) =>
      sideChat.decide(answer, "file")
        ? { answered: true }
        : activeLane(answer).decideFileApproval(answer),
    answerPlanQuestion(answer) {
      assertOpen();
      return sideChat.answerQuestion(answer)
        ? { answered: true }
        : turnLane(answer).answerPlanQuestion(answer);
    },
    getProjectReviewSettings: forward((host) => host.getProjectReviewSettings),
    setProjectReviewSetting: forward((host) => host.setProjectReviewSetting),
    navigateReviewSymbol: forward((host) => host.navigateReviewSymbol),
    startDetachedReview: (input) => foreground().host.startDetachedReview(input),
    submitMessage(input, origin?: "mobile", commit?: () => Promise<void>) {
      const lane =
        origin === "mobile" && input.expectedThreadId
          ? mobileLane(input.workspacePath, input.expectedThreadId)
          : foreground();
      try {
        const result = lane.host.submitMessage(input, origin, commit);
        if (origin === "mobile") markMobileTurnStarted(lane);
        return result;
      } catch (error) {
        if (origin === "mobile") releaseIdleMobileLane(lane);
        throw error;
      }
    },
    close: onceOnClose(async () => {
      closed = true;
      sidebarReads.abort();
      const project = lanes.selected.host.getWorkspace();
      if (project && project.kind !== "projectless") {
        // Both will-close and direct window.close use this path. Save before
        // asynchronous lane teardown or the SDK's last-window exit.
        try {
          store?.saveSidebarSnapshot(project.path);
        } catch {
          // Optional cache: keep the last successful atomic write and continue closing.
        }
      }
      try {
        await releaseResources(
          () => composerHandles.clear(),
          () => Promise.allSettled(sidebarCatalog.pendingReads()),
          () => windowThreadScans.close(),
          () => historyConnections.close(),
          () => sideChat.close(),
          () => reviews.close(),
          () => lanes.close(),
        );
      } finally {
        if (!conversationOptions.requestIds) requestIds.close();
      }
    }),
  };
}
