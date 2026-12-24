import type { ExternalAgentTools } from "../resources/externalAgentTool.ts";
import {
  browserAvailabilityContext,
  conversationInstructions,
} from "../turns/conversationInstructions.ts";
import { createConversationLease } from "./conversationLease.ts";
import type { VerifiedChildScope } from "../../codex/threads/projectThreads.ts";
import { readHistoryChildCompletion } from "../../codex/threads/history.ts";
import { createExecutionHistory } from "../../orchestration/execution/executionHistory.ts";
import {
  emitExecutionObservation,
  observeExecutionActivity,
  observeExecutionQueue,
  type ReadExecutionObserver,
} from "../../orchestration/execution/observation.ts";
import {
  readExecutionRecord,
  type ReadLoadedExecution,
} from "../../orchestration/execution/executionRecord.ts";
import { observeExecutionEvent } from "../../orchestration/execution/observeExecutionEvent.ts";
import { appendMobileReplay } from "../../orchestration/execution/mobileReplay.ts";
import { createProjectSources } from "../projects/projectSources.ts";
import { createChatDirectory } from "../localChat/chatDirectory.ts";
import { createThreadPreviews } from "../threads/threadPreviews.ts";
import {
  createComputerTurn,
  computerToolSpecs,
  type ComputerRuntime,
} from "../turns/computerTurn.ts";
import { createComputerPermissionPolicy } from "../turns/computerPermissionPolicy.ts";
import { createNavigationLedger } from "../../tools/browser/userProfile/navigationLedger.ts";
import { computerInstruction } from "../../tools/computer/windowRequest.ts";
import { createComputerSessionGrants } from "../turns/computerSessionGrants.ts";
import { createComputerTaskController } from "../turns/computerTaskController.ts";
import { type StagedProjectHistory } from "../projects/savedProjectNavigation.ts";
import { createWindowRequestIds } from "../turns/windowRequestIds.ts";
import { onceOnClose, releaseResources } from "../../platform/storage/resourceCleanup.ts";
import { isComputerToolName } from "@shared/computer/computerStepOutcome.ts";
import { DesktopToolError, type DesktopToolRequest } from "../../platform/toolContract.ts";
import {
  confirmPluginToolCall,
  type ChooseToolConsent,
  type ConfirmDesktopAction,
  type ToolChoice,
} from "../../codex/resources/pluginToolConsent.ts";
import { mcpApps } from "../../codex/resources/mcpApps.ts";
import {
  createDesktopManagementTools,
  desktopManagementForTurn,
} from "../resources/desktopManagementTools.ts";
import { type AgentsConcurrencyLimit } from "@shared/settings/agentsConcurrency.ts";
import { launchOfficialCodexThread } from "../../codex/threads/threadHandoff.ts";
import { createComposerResourceHandles } from "../../codex/resources/composerResources.ts";
import type { ModelDisplay } from "@shared/composer/composerModel.ts";
import {
  createDetachedReviews,
  runningReview,
  projectHasRunningReview,
  type DetachedReviewEvent,
} from "../reviews/detachedReviews.ts";
import { createSideChat } from "../sidechat/controller.ts";
import type { SideChatProgress } from "@shared/conversation/sidechat.ts";
import { realpathSync, statSync } from "node:fs";
import {
  allocateScratch,
  overlapsScratch,
  indexOverlapsProject,
  projectlessProtectedPaths,
} from "../localChat/localScratch.ts";
import { resolve } from "node:path";
import {
  createMessageQueue,
  validQueueId,
  type PausedQueueBackups,
} from "../turns/messageQueue.ts";
import type {
  ConversationEvent,
  DesktopConversationEvent,
  InterruptTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import {
  openConversation,
  type ConversationOptions,
  type TakeSupplementalTurnTerminal,
} from "../../codex/client/conversation.ts";
import { ComputerSelectionUnavailable } from "../../codex/turns/turnFailure.ts";
import { mainChatEngineKey } from "../../codex/runtime/engineOverrides.ts";
import { assertFullAccessAvailable, type SendPolicy } from "../../codex/turns/permissionAdapter.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import { discoverMcpDirectory } from "../../codex/resources/mcpDirectory.ts";
import { createWorkspaceDiscovery } from "../projects/composerDiscovery.ts";
import {
  createProjectTools,
  projectHasOperation,
  workspaceFor,
  type ConfirmGitUnstage,
  type ConfirmBoundedGitMutation,
} from "../projects/projectTools.ts";
import {
  createThreadCatalog,
  rejectArchivedRoute,
  type createWindowThreadScans,
} from "../threads/threadCatalog.ts";
import type { Conversation, Submission } from "../turns/mainChatSubmission.ts";
import { editingProjects, liveWorkspaceScopes } from "./workspaceScopes.ts";
import type { ProjectChecks } from "../checks/checkEvidence.ts";
export function createWorkspaceRuntime(
  pickDirectory: () => Promise<string[]>,
  options: Pick<
    ConversationOptions,
    "binary" | "onEvent" | "onUsage" | "artifactReceipts" | "attachmentDirectory"
  > & {
    projectChecks?: ProjectChecks;
    historyConnections?: import("../../codex/client/historyConnections.ts").HistoryConnections;
    readEngineOverrides?: () => NonNullable<ConversationOptions["engineOverrides"]>;
    onFirstText?: (thread: string, turn: string, ms: number) => void;
    readExecutionObserver?: ReadExecutionObserver;
    onSideChatProgress?: (message: SideChatProgress) => void;
    mobileQuestionsAvailable?: () => boolean;
    confirmDesktopAction?: ConfirmDesktopAction;
    mobileComputerReviewerBinding?: () => Promise<string | undefined>;
    confirmMobileComputerReview?: (
      path: string,
      thread: string,
      request: Parameters<ConfirmDesktopAction>[0],
      signal: AbortSignal,
      current: () => boolean,
    ) => Promise<boolean>;
    chooseToolConsent?: ChooseToolConsent;
    reviewMobileTool?: (
      path: string,
      thread: string,
      message: string,
      signal: AbortSignal,
      current: () => boolean,
      allowSession: boolean,
      local?: (signal: AbortSignal) => Promise<ToolChoice>,
    ) => Promise<ToolChoice>;
    requestIds?: ReturnType<typeof createWindowRequestIds>;
    pausedQueueBackups?: PausedQueueBackups;
    desktopForegroundEpoch?: () => number | undefined;
    sideProjectCurrent?: (path: string) => boolean;
    onDesktopCatalogChanged?: (
      workspacePath: string,
      scope?: import("@shared/desktopRpc.ts").DesktopCatalogChanged["scope"],
    ) => void;
    startDesktopChild?: (
      path: string,
      prompt: string,
      signal: AbortSignal,
      dispatch?: Pick<DesktopToolRequest, "enableDispatchTracking" | "markDispatched">,
    ) => Promise<import("@shared/settings/programming.ts").DesktopChildReceipt>;
    worktreeRecovery?: Pick<
      ReturnType<typeof import("../worktrees/worktreeRecovery.ts").createWorktreeRecovery>,
      "enter" | "leave" | "enroll"
    > & { holdNavigation?: (path: string) => undefined | (() => void) };
    desktopManagementStore?: ThreadStore;
    windowThreadScans?: ReturnType<typeof createWindowThreadScans>;
    sidebarCatalog?: ReturnType<typeof createThreadCatalog>;
    detachedReviews?: ReturnType<typeof createDetachedReviews>;
    onDetachedReviewEvent?: (message: DetachedReviewEvent) => void;
    projectAgentTools?: (path: string) => ExternalAgentTools | undefined;
    themeTool?: import("../../platform/toolContract.ts").DesktopTools["call"];
    desktopToolEnabled?: (name: string) => boolean;
    computerWindowEnabled?: () => boolean;
    computerSessionGrants?: ReturnType<typeof createComputerSessionGrants>;
    computerRuntime?: ComputerRuntime;
    fullAccessAvailable?: () => boolean;
  } = {
    binary: process.env.CODEXBUN_CODEX_BINARY,
    onEvent: () => {},
  },
  publish?: (message: DesktopConversationEvent) => void,
  store?: ThreadStore,
  scratchBase?: string,
  confirmGitUnstage?: ConfirmGitUnstage,
  launchCodexThread = launchOfficialCodexThread,
  confirmBoundedGitMutation?: ConfirmBoundedGitMutation,
  composerHandles = createComposerResourceHandles(),
  sharedSideChat?: ReturnType<typeof createSideChat>,
  resolveWorktreeParent?: import("../../tools/git/worktreeParent.ts").ResolveWorktreeParent,
) {
  const reviews =
    options.detachedReviews ??
    createDetachedReviews({
      binary: options.binary,
      onUsage: options.onUsage,
      publish: options.onDetachedReviewEvent,
      catalogChanged: options.onDesktopCatalogChanged,
      worktreeRecovery: options.worktreeRecovery,
    });

  const sideChat =
    sharedSideChat ??
    createSideChat({
      binary: options.binary,
      onUsage: options.onUsage,
      onFirstText: options.onFirstText,
      readExecutionObserver: options.readExecutionObserver,
      onProgress: options.onSideChatProgress,
      fullAccessAvailable: options.fullAccessAvailable,
      readEngineOverrides: options.readEngineOverrides,
      artifactReceipts: options.artifactReceipts,
      attachmentDirectory: options.attachmentDirectory,
      publish,
    });

  // A shared side session follows the window project, not a detachable main lane.
  const resetOwnedSideChat = () => (sharedSideChat ? undefined : sideChat.reset());

  const lastPath = store?.lastWorkspace();

  const state: {
    current: Workspace | null;
    scratch: ReturnType<typeof allocateScratch> | undefined;
    exhaustedScratch: Workspace | undefined;
    changing: boolean;
    hydrated: boolean;
    viewedThread:
      | {
          workspace: Workspace;
          id: string;
          modelDisplay?: ModelDisplay;
          turns?: Conversation["history"];
        }
      | undefined;
    stagedHistory: StagedProjectHistory | undefined;
    dirty: boolean;
    loading: Promise<Conversation["history"]> | undefined;
    pending: Promise<Workspace | null> | undefined;
    routing: { owner: AbortController; done: Promise<Workspace> } | undefined;
    opening: Promise<Conversation> | undefined;
    controller: AbortController | undefined;
    session: Conversation | undefined;
    closing: Promise<void> | undefined;
    windowClosed: boolean;
    active: Submission | undefined;
    onSubmissionIdle: (() => void) | undefined;
    latestTurn:
      | {
          workspace: Workspace;
          threadId: string;
          turnId: string;
          interrupted: boolean;
          terminalConflict?: true;
          recovery?: Submission["recovery"];
        }
      | undefined;
    historyRevision: number;
    childStatusRead: AbortController | undefined;
    mcpRead:
      | {
          owner: Workspace;
          session: Conversation | undefined;
          controller: AbortController;
          result: ReturnType<typeof discoverMcpDirectory>;
        }
      | undefined;
  } = {
    current: lastPath ? savedWorkspace(lastPath) : null,
    scratch: undefined,
    exhaustedScratch: undefined,
    changing: false,
    hydrated: false,
    viewedThread: undefined,
    stagedHistory: undefined,
    dirty: false,
    loading: undefined,
    pending: undefined,
    routing: undefined,
    opening: undefined,
    controller: undefined,
    session: undefined,
    closing: undefined,
    windowClosed: false,
    active: undefined,
    onSubmissionIdle: undefined,
    latestTurn: undefined,
    historyRevision: 0,
    childStatusRead: undefined,
    mcpRead: undefined,
  };

  if (lastPath) options.worktreeRecovery?.enter(lastPath);

  function trackWorkspaceChange<T extends Workspace | null>(
    next: T,
    deferLeave?: (leave: () => void) => void,
  ): T {
    const previousPath = state.current?.path;
    if (previousPath !== next?.path) {
      if (next?.path) options.worktreeRecovery?.enter(next.path);
      if (previousPath) {
        const leave = () => options.worktreeRecovery?.leave(previousPath);
        if (deferLeave) deferLeave(leave);
        else leave();
      }
    }
    return next;
  }

  function savedWorkspace(path: string, settings = store?.savedProjectSettings(path)): Workspace {
    const workspace = workspaceFor(path);
    return {
      ...workspace,
      name: settings?.name ?? workspace.name,
      ...(settings?.sourceDirectories?.length && { sourceDirectories: settings.sourceDirectories }),
    };
  }

  function assertSourceDirectory(path: string) {
    if (scratchBase && overlapsScratch(scratchBase, path))
      throw new Error("来源目录不能与本地聊天的私有目录重叠。");
  }

  const newLocalChatRequired = "此连接已结束。请点击「新聊天」，再从侧栏搜索打开已保存的聊天。";

  function requireLiveScratch(owner: Workspace) {
    if (owner === state.exhaustedScratch) throw new Error(newLocalChatRequired);
  }

  function detachScratch() {
    const scratch = state.scratch;
    state.exhaustedScratch = undefined;
    state.scratch = undefined;
    return () => scratch?.dispose();
  }

  function dropScratch() {
    state.exhaustedScratch = undefined;
    state.scratch?.dispose();
    state.scratch = undefined;
  }

  function verifySendScope(owner: Workspace, policy: SendPolicy, expectedThreadId?: string | null) {
    assertFullAccessAvailable(policy, options.fullAccessAvailable);
    if (owner.kind === "projectless" && policy !== "read-only" && policy !== "request-approval")
      throw new Error("无项目会话仅支持请求批准和只读。");
    if (policy === "full-access" && expectedThreadId === undefined)
      throw new Error("完全访问需要明确当前会话，未发送消息。");
    if (policy === "request-approval" || policy === "auto-review") {
      if (expectedThreadId === undefined)
        throw new Error("选择审批模式需要明确当前会话，未发送消息。");
      assertProjectRoot(engineCwd(owner));
    }
    if (expectedThreadId !== undefined && expectedThreadId !== ownedThreadId(owner))
      throw new Error("会话已切换，未发送消息。");
  }

  function engineCwd(owner: Workspace) {
    if (owner.kind !== "projectless") return owner.path;
    if (owner !== state.scratch?.workspace) throw new Error("本地聊天已切换。");
    return state.scratch.cwd();
  }

  let toolGrants = new Set<string>();

  let foregroundToolOwner = new AbortController();

  const computerRuntime = options.computerRuntime;
  // Keep pending navigation across turns without retaining their backends or approvals.
  const navigationLedger = computerRuntime && createNavigationLedger();

  function computerWindowAvailable(origin?: Submission["origin"]) {
    return (
      computerRuntime !== undefined &&
      process.platform === "win32" &&
      options.computerWindowEnabled?.() === true &&
      (origin === "mobile" ||
        !options.desktopForegroundEpoch ||
        options.desktopForegroundEpoch() !== undefined)
    );
  }

  const computerPermissionPolicy = createComputerPermissionPolicy(options);

  function releaseForegroundToolConsent() {
    foregroundToolOwner.abort();
    foregroundToolOwner = new AbortController();
    toolGrants = new Set();
  }

  // A spent transport retains its verified thread identity, never its send capability.
  const retired = new WeakSet<Conversation>();
  const { connect, retireScratchConnection, releaseConnection } = createConversationLease({
    state,
    retired,
    launch,
    bindNew(workspace, conversation, binding) {
      if (workspace.kind === "projectless" && binding) {
        const scratch = state.scratch;
        if (scratch?.workspace !== workspace) throw new Error("本地聊天已切换。");
        scratch.bind(conversation.threadId, binding.title);
        options.onDesktopCatalogChanged?.(workspace.path, "localChats");
      } else if (workspace.kind !== "projectless" && store) {
        ownedThreadId(workspace);
        store.bind(workspace.path, conversation.threadId, binding?.title);
      }
    },
  });
  const conversationRoutes = new WeakMap<
    Conversation,
    {
      mode: SendPolicy;
      childScope?: VerifiedChildScope;
      computerUsed: boolean;
      agentsConcurrencyLimit?: AgentsConcurrencyLimit;
      engineOverridesKey: string;
    }
  >();

  const requestIds = options.requestIds ?? createWindowRequestIds();

  const queue = createMessageQueue(
    store && scratchBase ? resolve(scratchBase, "..", "queue-journal") : undefined,
    options.readExecutionObserver &&
      ((action, row) =>
        observeExecutionQueue(options.readExecutionObserver, action, row, state.active)),
    options.pausedQueueBackups,
  );

  const executionHistory = createExecutionHistory(readHistoryChildCompletion);
  const historyOwner = new AbortController();

  const previews = createThreadPreviews({
    binary: options.binary,
    boundTurn,
    selectedProject,
    scopedStore,
    isCurrent: (project) => state.current === project,
  });

  const computerSessionGrants = options.computerSessionGrants ?? createComputerSessionGrants();
  const computerTasks = createComputerTaskController({
    sessionGrants: computerSessionGrants,
    grants: store?.computerTaskGrants,
    foregroundSignal: () => AbortSignal.any([foregroundToolOwner.signal, historyOwner.signal]),
    ownsSubmission,
    ownedThreadId,
    engineCwd,
    publish:
      publish &&
      ((message) => {
        const { event } = message;
        if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt)
          options.artifactReceipts?.computerApprovals?.remember(message.workspacePath, event);
        publishSubmissionMessage(message);
      }),
  });

  const liveWorkspaceScope = () => ({
    currentPath: state.current?.kind !== "projectless" ? state.current?.path : undefined,
    threadId: state.session?.threadId ?? state.viewedThread?.id,
    activePath:
      state.active?.workspace.kind !== "projectless" ? state.active?.workspace.path : undefined,
    currentLocalThread: state.current?.kind === "projectless" ? state.scratch?.threadId : undefined,
    activeLocalThread:
      state.active?.workspace.kind === "projectless" ? state.scratch?.threadId : undefined,
    routing: Boolean(state.routing || state.pending),
    switchingLocal: Boolean(state.changing),
    invalidateEditedHistory(workspacePath: string) {
      if (state.current?.path !== workspacePath) return;
      executionHistory.invalidate(workspacePath);
      state.historyRevision++;
      state.hydrated = false;
      state.dirty = true;
      state.stagedHistory = undefined;
      state.latestTurn = undefined;
      previews.cancel();
      if (state.session) retired.add(state.session);
    },
  });

  const mcp = mcpApps({
    binary: options.binary,
    signal: historyOwner.signal,
    assertOwner(source) {
      const owner = selectedProject(source.workspacePath);
      if (
        !isCurrentWorkspace(owner) ||
        savedStore().projectThreads(owner.path).activeThreadId !== source.threadId
      )
        throw new Error("MCP 界面不属于当前会话。");
    },
    confirm: (title, message, signal) =>
      options.confirmDesktopAction?.({ title, message }, signal) ?? Promise.resolve(false),
  });

  const threadCatalog = createThreadCatalog(
    savedStore,
    options.binary,
    historyOwner.signal,
    options.windowThreadScans,
  );

  const sources = createProjectSources({
    pickDirectory,
    savedStore,
    assertSourceDirectory,
    isChanging: () => state.changing,
    applySettings(path, settings) {
      const updated = savedWorkspace(path, settings);
      if (state.current?.path === path) applyProjectSettings(state.current, updated);
      return updated;
    },
  });

  const chatDirectory = createChatDirectory({
    savedStore,
    localChatIndex,
    threadCatalog,
    savedWorkspace,
    isClosed: () => state.windowClosed,
  });

  const discovery = createWorkspaceDiscovery({
    binary: options.binary,
    store,
    composerHandles,
    selectedProject,
    selectedTarget,
    assertProjectRoot,
    engineCwd,
  });

  const tools = createProjectTools({
    selectedProject,
    isCurrent: isCurrentWorkspace,
    isSelected: (owner) => !state.changing && isCurrentWorkspace(owner),
    writeBlocked: () =>
      navigationBusy() ||
      sideChat.busy() ||
      !!(state.current && projectHasOperation(state.current.path)),
    reserveNavigation() {
      state.changing = true;
      return () => {
        state.changing = false;
      };
    },
    savedStore,
    readWorktreeActivity(target) {
      const currentWorkspacePaths: string[] = [];
      const activeWorkspacePaths: string[] = projectHasRunningReview(target) ? [target] : [];
      for (const readScope of liveWorkspaceScopes) {
        const scope = readScope();
        if (scope.currentPath) currentWorkspacePaths.push(scope.currentPath);
        if (scope.activePath) activeWorkspacePaths.push(scope.activePath);
        // A different lane may be opening the target and still display its old route.
        if (readScope !== liveWorkspaceScope && scope.routing) activeWorkspacePaths.push(target);
      }
      return { currentWorkspacePaths, activeWorkspacePaths };
    },
    assertProjectRoot,
    assertSourceDirectory,
    confirmGitUnstage,
    confirmBoundedGitMutation,
    resolveWorktreeParent,
    enrollWorktree: options.worktreeRecovery?.enroll,
  });

  function isCurrentWorkspace(owner: Workspace) {
    return !state.windowClosed && state.current === owner;
  }

  function release({ refreshingHistory = false, detachConnection = false } = {}) {
    if (!refreshingHistory) releaseForegroundToolConsent();
    state.childStatusRead?.abort();
    state.mcpRead?.controller.abort();
    discovery.abortPlanDiscovery();
    // A refresh can retain the last observed ID to detect stale history, not permission to send.
    if (refreshingHistory && state.latestTurn) state.latestTurn.interrupted = false;
    else state.latestTurn = undefined;
    previews.cancel();
    tools.invalidatePreviews();
    queue.clear(state.active?.dispatch?.row);
    state.active = undefined;
    state.hydrated = false;
    state.viewedThread = undefined;
    state.stagedHistory = undefined;
    state.dirty = false;
    return releaseConnection(detachConnection);
  }

  // Preserve the project's terminal and discovery state. Only a fully opened,
  // idle conversation can be detached; at most one may drain behind this lane.
  let retiringSession: Promise<void> | undefined;
  function releaseForThreadSwitch() {
    if (!sharedSideChat || !state.session || state.active || state.scratch || retiringSession)
      return release({ detachConnection: true });
    const path = state.current?.path;
    // The lane may leave this project before the detached transport has stopped.
    if (path) options.worktreeRecovery?.enter(path);
    retiringSession = releaseResources(() => release({ detachConnection: true }))
      .finally(() => {
        retiringSession = undefined;
        if (path) options.worktreeRecovery?.leave(path);
      })
      .catch((error) => console.warn("未能关闭此前会话。", error));
    return Promise.resolve();
  }

  function navigationBusy() {
    return Boolean(
      state.windowClosed || state.changing || state.closing || state.loading || state.active,
    );
  }

  function scopedStore(workspacePath: string) {
    if (
      state.windowClosed ||
      state.changing ||
      !state.current ||
      state.current.path !== workspacePath
    )
      throw new Error("Workspace is busy or no longer selected");
    if (!store) throw new Error("Workspace thread store is unavailable");
    return store;
  }

  function assertIdleThread(workspacePath: string, threadId: string, allowIdleSiblings = false) {
    if (runningReview(workspacePath, threadId)) throw new Error("独立审查正在运行。");
    for (const readScope of liveWorkspaceScopes) {
      const scope = readScope();
      if (
        scope.routing ||
        (scope.currentPath === workspacePath &&
          (scope.threadId === threadId ||
            (scope.activePath === workspacePath && (!allowIdleSiblings || !scope.threadId))))
      )
        throw new Error("请先关闭或切换正在使用该会话的窗口。");
    }
  }

  const managementStore = options.desktopManagementStore ?? store;

  const managementTools =
    managementStore &&
    createDesktopManagementTools({
      toolEnabled: options.desktopToolEnabled,
      themeTool:
        options.themeTool &&
        ((request, signal) =>
          options.themeTool!(request, AbortSignal.any([signal, foregroundToolOwner.signal]))),
      binary: options.binary,
      store: managementStore,
      readThreads: threadCatalog.readManagementThreads,
      assertThreadIdle(path, id) {
        try {
          assertIdleThread(path, id, true);
        } catch {
          throw new DesktopToolError("busy");
        }
      },
      assertProjectRemovable(path) {
        if (
          editingProjects.has(path) ||
          [...liveWorkspaceScopes].some((read) => {
            const scope = read();
            return scope.routing || scope.currentPath === path || scope.activePath === path;
          })
        )
          throw new DesktopToolError("busy");
      },
      createChat: options.startDesktopChild,
      confirm: options.confirmDesktopAction,
      changed: options.onDesktopCatalogChanged,
    });

  const sideConversationTools =
    (
      workspace: Workspace,
      requestId?: string,
      selected?: true,
      text = "",
    ): NonNullable<Parameters<typeof sideChat.send>[1]> =>
    (scope) => {
      const { current, currentThread, signal: owner, mode: sideMode } = scope;
      // Side turns belong to the window project and can outlive a selected main lane.
      const projectCurrent = () =>
        options.sideProjectCurrent?.(workspace.path) ??
        (!state.windowClosed && state.current?.path === workspace.path);
      const computer = () => {
        if (!store || !publish || !computerRuntime || process.platform !== "win32") return {};
        // The engine saves tool schemas when the thread starts, before any later selection.
        if (!selected)
          return {
            computerTool: {
              specs: computerToolSpecs,
              async call() {
                throw new DesktopToolError("not_allowed");
              },
            },
          };
        if (!requestId || !computerWindowAvailable()) return {};
        computerInstruction(text);
        const submission = { workspace, requestId };
        const valid = () => !!currentThread() && computerWindowAvailable() && projectCurrent();
        const controller = createComputerTaskController({
          sessionGrants: computerSessionGrants,
          grants: store.computerTaskGrants,
          foregroundSignal: () => owner,
          ownsSubmission: valid,
          ownedThreadId: () => currentThread() ?? null,
          engineCwd,
          publish: ({ event }) => {
            if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt)
              options.artifactReceipts?.computerApprovals?.remember(workspace.path, event);
            if (event.type === "commandApprovalRequested" || event.type === "commandApprovalClosed")
              scope.emit(event);
          },
        });
        let turn: ReturnType<typeof createComputerTurn> | undefined;
        return {
          computerEligible: valid,
          selectedComputerContext: (boundTools: ReadonlySet<string>) =>
            valid() ? browserAvailabilityContext(boundTools, false) : undefined,
          computerTool: {
            specs: computerToolSpecs,
            async call(request: DesktopToolRequest, signal: AbortSignal) {
              if (
                !valid() ||
                !current(request.threadId, request.turnId) ||
                !isComputerToolName(request.name)
              )
                throw new DesktopToolError("not_allowed");
              assertFullAccessAvailable(sideMode, options.fullAccessAvailable);
              turn ??= createComputerTurn({
                runtime: {
                  ...computerRuntime,
                  navigationLedger: navigationLedger?.forThread(request.threadId),
                },
                direct: (call, lifetime, execute) => {
                  if (!valid() || !current(call.threadId, call.turnId))
                    throw new DesktopToolError("not_allowed");
                  assertFullAccessAvailable(sideMode, options.fullAccessAvailable);
                  return controller.runDirect(
                    submission,
                    call.turnId,
                    AbortSignal.any([
                      owner,
                      lifetime,
                      ...(call.computerRecipientSignal ? [call.computerRecipientSignal] : []),
                    ]),
                    call.computerRecipient,
                    execute,
                    call.computerRecipientSignal,
                    computerPermissionPolicy(call, sideMode),
                  );
                },
              });
              return turn.step(request, AbortSignal.any([signal, owner]));
            },
          },
          decideComputer: (
            answer: import("../../../shared/conversation/conversation.ts").DecideCommandApproval,
          ) => controller.decide(submission, answer),
          closeComputer: () => turn?.close(),
        };
      };
      return {
        ...computer(),
        ...(store &&
          requestId &&
          options.confirmDesktopAction && {
            desktopConsent: (params, turnCurrent, signal, source) => {
              const thread = currentThread();
              if (!thread || !projectCurrent()) return Promise.resolve(false);
              const eligible = () => turnCurrent() && current(thread) && projectCurrent();
              return confirmPluginToolCall(
                params,
                eligible,
                options.confirmDesktopAction!,
                AbortSignal.any([signal, owner]),
                {
                  source,
                  grants: managementStore?.pluginGrants(workspace.path, thread) ?? toolGrants,
                  choose:
                    options.chooseToolConsent &&
                    ((details, signal, snapshot, remember) =>
                      options.chooseToolConsent!(details, signal, snapshot, remember, {
                        workspacePath: workspace.path,
                        threadId: thread,
                      })),
                  review:
                    options.reviewMobileTool &&
                    ((message, signal, local, allowSession) =>
                      options.reviewMobileTool!(
                        workspace.path,
                        thread,
                        message,
                        signal,
                        eligible,
                        allowSession,
                        local,
                      )),
                },
              );
            },
          }),
        ...(store &&
          requestId &&
          managementTools && {
            desktopTools: desktopManagementForTurn(
              managementTools,
              sideMode,
              (request) => {
                assertFullAccessAvailable(sideMode, options.fullAccessAvailable);
                if (
                  !current(request.threadId, request.turnId) ||
                  (request.name === "web_extract" && !projectCurrent())
                )
                  throw new DesktopToolError("not_allowed");
                assertProjectRoot(workspace.path);
              },
              owner,
              options.confirmDesktopAction,
            ),
          }),
      };
    };

  function launch(
    workspace: Workspace,
    resumeThreadId: string | undefined,
    owner: AbortController,
    mode: SendPolicy = "read-only",
    agentsConcurrencyLimit?: AgentsConcurrencyLimit,
    useProviderDefault?: boolean,
    initialThreadName?: string,
    childScope?: VerifiedChildScope,
  ) {
    const registered = store && workspace.kind !== "projectless";
    if (childScope && !registered) throw new Error("子代理续聊需要已注册的项目。");
    const budgets = registered ? store.managedBudgets : undefined;
    const checkOwner = resumeThreadId && budgets?.exists() ? budgets.checkOwner : undefined;
    if (checkOwner && resumeThreadId) budgets?.refuseMarked(resumeThreadId);
    const link =
      registered && !resumeThreadId
        ? store.savedProjectSettings?.(workspace.path)?.codexLink
        : undefined;
    const engineOverrides = options.readEngineOverrides?.();
    const engineOverridesKey = mainChatEngineKey(engineOverrides);
    const deadline = setTimeout(() => owner.abort(), 45_000);
    const projectChecks =
      workspace.kind !== "projectless"
        ? options.projectChecks?.openLive(workspace.path, resumeThreadId, owner.signal)
        : undefined;
    // Use the same callback binding for the context and for execution. The
    // context never probes the relay or treats a previous share as verified.
    const extensionPrompt = (origin: Submission["origin"]) =>
      origin === undefined ? options.confirmDesktopAction : undefined;
    return openConversation({
      instructions: {
        ...conversationInstructions,
        selectedComputerContext: (boundTools) => {
          const submission = state.active;
          if (!submission?.computerInstruction) return;
          return browserAvailabilityContext(
            boundTools,
            Boolean(extensionPrompt(submission.origin)),
          );
        },
      },
      engineOverrides,
      ...(link?.shareThreads ? { projectId: link.projectId } : {}),
      onUsage: options.onUsage,
      ...(checkOwner ? { checkResumedBudgetOwner: checkOwner } : {}),
      binary: options.binary,
      mode,
      resumeThreadId,
      fullAccessAvailable: options.fullAccessAvailable,
      ...(initialThreadName !== undefined ? { initialThreadName } : {}),
      useProviderDefault,
      agentsConcurrencyLimit,
      workspace: engineCwd(workspace),
      ...(workspace.kind === "projectless" ? { localChat: true } : {}),
      requireCanonicalWorkspace: Boolean(store),
      ...(registered &&
        childScope && {
          nativeChildContinuation: {
            ...childScope,
            boundParentIds: store.projectThreads(workspace.path).threads.map(({ id }) => id),
            isCurrent() {
              const submission = state.active;
              return (
                !!submission?.requestId &&
                !submission.origin &&
                !submission.dispatch &&
                !submission.editFrom &&
                submission.continueFromTurnId === undefined &&
                !submission.terminal &&
                submission.workspace === workspace &&
                state.controller === owner &&
                !owner.signal.aborted &&
                ownsSubmission(submission) &&
                ownedThreadId(workspace) === childScope.threadId
              );
            },
          },
        }),
      artifactReceipts: options.artifactReceipts,
      attachmentDirectory: options.attachmentDirectory,
      enableDefaultQuestions:
        publish && (registered || workspace.kind === "projectless")
          ? () => {
              const submission = state.active;
              return Boolean(
                submission?.requestId &&
                (!submission.origin ||
                  (submission.origin === "mobile" && options.mobileQuestionsAvailable?.())) &&
                submission.continueFromTurnId === undefined &&
                submission.workspace === workspace &&
                submission.conversation === state.session &&
                state.controller === owner &&
                !owner.signal.aborted &&
                ownsSubmission(submission),
              );
            }
          : undefined,
      // Preserve 05b's one-shot reply to a specific file request without changing thread policy.
      enableFileApprovals:
        workspace.kind === "projectless" && mode !== "request-approval"
          ? false
          : () => {
              const submission = state.active;
              return Boolean(
                publish &&
                submission?.requestId &&
                submission.origin !== "desktop-child" &&
                submission.continueFromTurnId === undefined &&
                submission.workspace === workspace &&
                submission.conversation === state.session &&
                state.session &&
                state.controller === owner &&
                !owner.signal.aborted &&
                ownsSubmission(submission),
              );
            },
      desktopConsent:
        registered && options.confirmDesktopAction
          ? async (params, turnCurrent, signal, source) => {
              const submission = state.active;
              const epoch = options.desktopForegroundEpoch?.();
              const mobile = submission?.origin === "mobile";
              if (mobile && !options.reviewMobileTool) return false;
              if (!mobile && options.desktopForegroundEpoch && epoch === undefined) return false;
              const current = () =>
                turnCurrent() &&
                (mobile || options.desktopForegroundEpoch?.() === epoch) &&
                !!submission?.requestId &&
                (!submission.origin || mobile) &&
                !submission.dispatch &&
                !submission.continueFromTurnId &&
                state.active === submission &&
                submission.workspace === workspace &&
                state.controller === owner &&
                !owner.signal.aborted &&
                submission.conversation === state.session &&
                !!state.session &&
                ownsSubmission(submission);
              if (!current() || !state.session) return false;
              const thread = state.session.threadId;
              return confirmPluginToolCall(
                params,
                current,
                options.confirmDesktopAction!,
                AbortSignal.any(
                  mobile
                    ? [signal, owner.signal]
                    : [signal, owner.signal, foregroundToolOwner.signal],
                ),
                {
                  source,
                  grants: managementStore?.pluginGrants(workspace.path, thread) ?? toolGrants,
                  choose:
                    !mobile && options.chooseToolConsent
                      ? (details, owner, snapshot, remember) =>
                          options.chooseToolConsent!(details, owner, snapshot, remember, {
                            workspacePath: workspace.path,
                            threadId: thread,
                          })
                      : undefined,
                  review:
                    options.reviewMobileTool &&
                    ((message, owner, local, allowSession) =>
                      options.reviewMobileTool!(
                        workspace.path,
                        thread,
                        message,
                        owner,
                        current,
                        allowSession,
                        mobile ? undefined : local,
                      )),
                },
              );
            }
          : undefined,
      ...(computerRuntime &&
        store &&
        process.platform === "win32" && {
          computerSelected: () => {
            const submission = state.active;
            if (!submission?.computerInstruction) return false;
            if (
              submission.workspace !== workspace ||
              state.controller !== owner ||
              submission.conversation !== state.session ||
              !computerWindowAvailable(submission.origin) ||
              !ownsSubmission(submission)
            )
              throw new ComputerSelectionUnavailable();
            return true;
          },
          computerTool: {
            specs: computerToolSpecs,
            async call(request, signal) {
              const submission = state.active;
              const instruction = submission?.computerInstruction;
              if (
                !submission ||
                !isComputerToolName(request.name) ||
                !instruction ||
                !submission.requestId ||
                submission.origin === "desktop-child" ||
                submission.terminal ||
                submission.workspace !== workspace ||
                state.controller !== owner ||
                !ownsSubmission(submission) ||
                submission.conversation !== state.session ||
                state.session?.threadId !== request.threadId ||
                submission.turnId !== request.turnId ||
                ownedThreadId(workspace) !== request.threadId ||
                !computerWindowAvailable(submission.origin)
              )
                throw new DesktopToolError("not_allowed");
              assertFullAccessAvailable(mode, options.fullAccessAvailable);
              const handoffEpoch = options.desktopForegroundEpoch?.();
              const confirm = options.confirmDesktopAction;
              const confirmExtension = extensionPrompt(submission.origin);
              submission.computerTurn ??= createComputerTurn({
                runtime: {
                  ...computerRuntime,
                  navigationLedger: navigationLedger?.forThread(request.threadId),
                },
                ...(!submission.origin &&
                  !submission.observeOnly &&
                  submission.continueFromTurnId === undefined &&
                  mode !== "read-only" &&
                  handoffEpoch !== undefined &&
                  confirm && {
                    async confirmHandoff(signal: AbortSignal) {
                      const owns = () =>
                        !signal.aborted &&
                        (mode !== "full-access" || options.fullAccessAvailable?.() !== false) &&
                        state.active === submission &&
                        !submission.terminal &&
                        submission.turnId === request.turnId &&
                        state.session?.threadId === request.threadId &&
                        ownedThreadId(workspace) === request.threadId &&
                        options.desktopForegroundEpoch?.() === handoffEpoch &&
                        computerWindowAvailable() &&
                        ownsSubmission(submission);
                      if (!owns()) return false;
                      const confirmed = await confirm(
                        {
                          title: "手动操作 Chrome，完成后交回",
                          message:
                            "Agent 已暂停。请切到本次任务打开的 Chrome 窗口，在原标签页手动操作。完成后回到这里，点‘允许一次’仅表示交回控制权，不授权读取或操作网页。请在 60 秒内交回；取消或超时会结束此浏览器会话。",
                        },
                        signal,
                      );
                      return confirmed && owns();
                    },
                  }),
                ...(confirmExtension && {
                  async confirmExtensionShare(reason: "share" | "resume", signal: AbortSignal) {
                    const owns = () =>
                      !signal.aborted &&
                      (mode !== "full-access" || options.fullAccessAvailable?.() !== false) &&
                      state.active === submission &&
                      !submission.terminal &&
                      state.controller === owner &&
                      submission.conversation === state.session &&
                      state.session?.threadId === request.threadId &&
                      submission.turnId === request.turnId &&
                      ownedThreadId(workspace) === request.threadId &&
                      computerWindowAvailable() &&
                      ownsSubmission(submission);
                    if (!owns()) return false;
                    const confirmed = await confirmExtension(
                      {
                        title:
                          reason === "share"
                            ? "共享 Chrome 标签页后继续"
                            : "恢复原 Chrome 标签页后继续",
                        message:
                          reason === "share"
                            ? "请打开目标网页的 CodexBun 扩展浮窗，选择共享此标签页。完成后回到这里，点「允许一次」检查共享；这一步不会授权读取或操作网页。"
                            : "请打开 CodexBun 扩展浮窗，恢复原标签页的共享。完成后回到这里，点「允许一次」重新检查网页；不会重复执行先前的输入。",
                      },
                      signal,
                    );
                    return confirmed && owns();
                  },
                }),
                direct: (call, lifetime, execute) => {
                  if (
                    !ownsSubmission(submission) ||
                    submission.terminal ||
                    state.controller !== owner ||
                    submission.conversation !== state.session ||
                    state.session?.threadId !== call.threadId ||
                    submission.turnId !== call.turnId ||
                    ownedThreadId(workspace) !== call.threadId ||
                    !computerWindowAvailable(submission.origin)
                  )
                    throw new DesktopToolError("not_allowed");
                  assertFullAccessAvailable(mode, options.fullAccessAvailable);
                  return computerTasks.runDirect(
                    submission,
                    call.turnId,
                    AbortSignal.any([
                      owner.signal,
                      lifetime,
                      ...(call.computerRecipientSignal ? [call.computerRecipientSignal] : []),
                    ]),
                    call.computerRecipient,
                    execute,
                    call.computerRecipientSignal,
                    computerPermissionPolicy(
                      call,
                      mode,
                      submission.origin === "mobile"
                        ? (details, signal) =>
                            options.confirmMobileComputerReview?.(
                              workspace.path,
                              call.threadId,
                              details,
                              signal,
                              () =>
                                !signal.aborted &&
                                state.active === submission &&
                                !submission.terminal &&
                                submission.turnId === call.turnId &&
                                submission.conversation === state.session &&
                                ownedThreadId(workspace) === call.threadId &&
                                computerWindowAvailable("mobile") &&
                                ownsSubmission(submission),
                            ) ?? Promise.resolve(false)
                        : options.confirmDesktopAction,
                      submission.origin === "mobile" ? "mobile" : "desktop",
                    ),
                  );
                },
              });
              return submission.computerTurn.step(
                request,
                AbortSignal.any([
                  signal,
                  owner.signal,
                  foregroundToolOwner.signal,
                  historyOwner.signal,
                ]),
              );
            },
          },
        }),
      ...(registered && managementTools
        ? {
            desktopTools: desktopManagementForTurn(
              managementTools,
              mode,
              (request) => {
                assertFullAccessAvailable(mode, options.fullAccessAvailable);
                const submission = state.active;
                if (
                  !submission?.requestId ||
                  (request.name === "theme_create" &&
                    options.desktopForegroundEpoch &&
                    options.desktopForegroundEpoch() === undefined) ||
                  submission.origin ||
                  submission.dispatch ||
                  submission.continueFromTurnId !== undefined ||
                  submission.terminal ||
                  submission.workspace !== workspace ||
                  !ownsSubmission(submission) ||
                  state.controller !== owner ||
                  submission.conversation !== state.session ||
                  state.session?.threadId !== request.threadId ||
                  submission.turnId !== request.turnId ||
                  ownedThreadId(workspace) !== request.threadId
                )
                  throw new DesktopToolError("not_allowed");
              },
              AbortSignal.any([owner.signal, historyOwner.signal]),
              options.confirmDesktopAction,
              true,
              () => {
                const epoch = options.desktopForegroundEpoch?.();
                return {
                  owner: foregroundToolOwner.signal,
                  assertCurrent() {
                    if (
                      options.desktopForegroundEpoch &&
                      (epoch === undefined || options.desktopForegroundEpoch() !== epoch)
                    )
                      throw new DesktopToolError("not_allowed");
                  },
                };
              },
              !childScope &&
                mode !== "read-only" &&
                !state.active?.origin &&
                !state.active?.dispatch
                ? options.projectAgentTools?.(workspace.path)
                : undefined,
            ),
          }
        : {}),
      signal: owner.signal,
      onRecoveryPacket(packet) {
        const submission = state.active;
        if (
          submission?.recovery &&
          state.controller === owner &&
          submission.conversation === state.session &&
          ownsSubmission(submission)
        )
          submission.recovery.observe(packet);
      },
      supplementalTurnTerminalEvidence: true,
      onEvent(event, takeSupplementalTerminal) {
        const submission = state.active;
        if (
          event.type !== "thread" &&
          state.controller === owner &&
          submission?.conversation &&
          submission.conversation === state.session &&
          submission.workspace === workspace
        ) {
          const projected =
            projectChecks && ownsSubmission(submission) ? projectChecks.observe(event) : event;
          publishTurnEvent(submission, projected, mode, takeSupplementalTerminal);
        } else takeSupplementalTerminal?.();
      },
    })
      .then(
        (conversation) => {
          conversationRoutes.set(conversation, {
            mode,
            childScope,
            computerUsed: false,
            agentsConcurrencyLimit,
            engineOverridesKey,
          });
          if (projectChecks) {
            const close = conversation.close;
            conversation.close = async () => {
              try {
                await close();
              } finally {
                projectChecks.close();
              }
            };
          }
          return conversation;
        },
        (error: unknown) => {
          projectChecks?.close();
          throw error;
        },
      )
      .finally(() => clearTimeout(deadline));
  }

  function savedStore() {
    if (state.windowClosed || !store) throw new Error("Saved projects are unavailable");
    return store;
  }

  function localChatIndex() {
    if (!scratchBase || !statSync(scratchBase, { throwIfNoEntry: false })) return;
    if (
      realpathSync.native(scratchBase) !== scratchBase ||
      projectlessProtectedPaths(savedStore()).some((path) =>
        indexOverlapsProject(scratchBase, path),
      )
    )
      throw new Error("无法隔离本地聊天目录。");
    return scratchBase;
  }

  function assertProjectRoot(path: string) {
    if (store && realpathSync.native(path) !== path)
      throw new Error("The registered project directory has changed");
  }

  function assertReviewEnabled(path: string) {
    if (store && !store.getProjectReviewSettings(path).reviewEnabled)
      throw new Error("此项目已关闭代码审查。");
  }

  // Keep the lane's scoped reader (including pins). This snapshot is for the
  // current synchronous guard only, not for a later callback or request.
  function readOwnedRoute(workspace: Workspace): {
    threadId: string | null;
    catalog?: ReturnType<ThreadStore["projectThreads"]>;
  } {
    if (workspace.kind === "projectless") {
      engineCwd(workspace);
      return { threadId: state.session?.threadId ?? state.scratch?.threadId ?? null };
    }
    assertProjectRoot(workspace.path);
    const catalog = store?.projectThreads(workspace.path);
    return {
      threadId: catalog ? catalog.activeThreadId : (state.session?.threadId ?? null),
      catalog,
    };
  }

  function ownedThreadId(workspace: Workspace) {
    return readOwnedRoute(workspace).threadId;
  }

  function recoveryProject(workspacePath: string, threadId: string) {
    const owner = selectedProject(workspacePath);
    assertProjectRoot(owner.path);
    const snapshot = scopedStore(owner.path).projectThreads(owner.path);
    if (
      state.closing ||
      !validQueueId(threadId) ||
      snapshot.activeThreadId !== threadId ||
      (state.session && state.session.threadId !== threadId)
    )
      throw new Error("会话已切换，无法操作暂停消息。");
    rejectArchivedRoute(snapshot, threadId);
    return owner;
  }

  function ownsSubmission(submission: Submission) {
    return (
      state.active === submission &&
      state.current === submission.workspace &&
      !state.windowClosed &&
      !state.changing &&
      !state.closing
    );
  }

  function publishSubmissionMessage(message: DesktopConversationEvent) {
    const active = state.active;
    // Locally owned Computer approval receipts use this path rather than App Server onEvent.
    if (
      active &&
      !message.sideChat &&
      active.requestId === message.requestId &&
      active.workspace.path === message.workspacePath &&
      ownsSubmission(active)
    ) {
      const event = message.event;
      if (
        (event.type === "commandApprovalClosed" && event.computerApprovalReceipt) ||
        (event.type === "commandApprovalRequested" && event.computerApproval)
      ) {
        observeExecutionEvent(active, event);
        observeExecutionActivity(options.readExecutionObserver, active, event);
      }
    }
    message = appendMobileReplay(state.active, message);
    publish?.(message);
  }

  const readLoadedExecution: ReadLoadedExecution = ({ workspacePath, threadId, turnId }) => {
    const selected = state.current;
    if (
      !selected ||
      selected.path !== workspacePath ||
      state.windowClosed ||
      state.changing ||
      state.closing
    )
      return;
    const active = state.active;
    const live = active && ownsSubmission(active) ? active : undefined;
    const loadedThreadId =
      live?.conversation?.threadId ??
      state.session?.threadId ??
      (state.viewedThread?.workspace === selected ? state.viewedThread.id : undefined);
    if (loadedThreadId !== threadId) return;
    return executionHistory.read(workspacePath, threadId, turnId, live);
  };

  function publishTurnEvent(
    submission: Submission,
    event: ConversationEvent,
    mode?: SendPolicy,
    takeSupplementalTerminal?: TakeSupplementalTurnTerminal,
  ) {
    if (!ownsSubmission(submission)) {
      takeSupplementalTerminal?.();
      return;
    }
    const observed = observeExecutionEvent(submission, event);
    if (takeSupplementalTerminal && observed !== "terminal") takeSupplementalTerminal();
    if (observed === "bound" && event.type === "turn") {
      state.latestTurn = {
        workspace: submission.workspace,
        threadId: event.threadId,
        turnId: event.turnId,
        interrupted: false,
        recovery: submission.recovery,
      };
    } else if (
      observed === "terminal" &&
      (event.type === "completed" || event.type === "interrupted")
    ) {
      // Neither the renderer nor mobile persistence can retract a published terminal event.
      if (takeSupplementalTerminal)
        submission.pendingTerminal = { event, take: takeSupplementalTerminal };
      else if (state.latestTurn?.turnId === event.turnId)
        state.latestTurn.interrupted = submission.terminal === "interrupted";
      previews.cancel();
    } else if (observed === "firstText" && options.onFirstText) {
      const {
        threadId,
        turn: receipt,
        host: { firstTextMs },
      } = readExecutionRecord(submission);
      if (threadId !== undefined && receipt && firstTextMs !== undefined)
        options.onFirstText(threadId, receipt.id, firstTextMs);
    }
    if (observed === "bound")
      emitExecutionObservation(options.readExecutionObserver, submission, "accepted");
    else if (observed === "firstText")
      emitExecutionObservation(
        options.readExecutionObserver,
        submission,
        "firstText",
        submission.firstTextMs,
      );
    else if (
      !(event.type === "commandApprovalClosed" && event.computerApprovalReceipt) &&
      !(event.type === "commandApprovalRequested" && event.computerApproval)
    )
      observeExecutionActivity(options.readExecutionObserver, submission, event);
    if (takeSupplementalTerminal) return;
    deliverTurnEvent(submission, event, mode);
  }

  function deliverTurnEvent(submission: Submission, event: ConversationEvent, mode?: SendPolicy) {
    options.onEvent(event);
    if (submission.requestId)
      publishSubmissionMessage({
        requestId: submission.requestId,
        workspacePath: submission.workspace.path,
        ...(event.type === "planQuestionRequested" && mode && { questionPermissionMode: mode }),
        event,
      });
  }

  function activeSession(target: Pick<SubmitMessage, "workspacePath" | "requestId">) {
    if (
      !target ||
      !state.active?.requestId ||
      !ownsSubmission(state.active) ||
      state.active.workspace.path !== target.workspacePath ||
      state.active.requestId !== target.requestId ||
      state.active.conversation !== state.session
    )
      return;
    return state.active.conversation;
  }

  function boundTurn(target: InterruptTurn) {
    const submission = state.active;
    const owner = activeSession(target);
    if (
      !submission ||
      !owner ||
      !submission.turnId ||
      submission.terminal ||
      target.turnId !== submission.turnId ||
      target.threadId !== owner.threadId ||
      state.controller?.signal.aborted ||
      ownedThreadId(submission.workspace) !== owner.threadId
    )
      throw new Error("当前项目或回合已切换，未发送消息。");
    return { submission, owner };
  }

  function boundInputTurn(target: InterruptTurn) {
    const turn = boundTurn(target);
    // Inspect the verified writer, not the caller's IDs or optional permission mode.
    if (conversationRoutes.get(turn.owner)?.childScope)
      throw new Error("已核验的子代理会话仅允许明确选择后的只读续聊，不支持引导或排队。");
    return turn;
  }

  // Renderer paths are routing assertions, never a caller-selected cwd. A read may
  // finish after a project switch; only release its result to the original selection.
  function selectedProject(path: string) {
    const owner = selectedTarget(path);
    if (owner.kind === "projectless") throw new Error("本地聊天不提供项目工具。");
    return owner;
  }

  function applyProjectSettings(owner: Workspace, updated: Workspace) {
    // Live sessions hold this owner by reference.
    owner.name = updated.name;
    if (updated.sourceDirectories) owner.sourceDirectories = updated.sourceDirectories;
    else delete owner.sourceDirectories;
  }

  function selectedTarget(path: string) {
    if (state.windowClosed || state.changing || !state.current || state.current.path !== path)
      throw new Error("项目已切换，请重新打开项目工具。");
    return state.current;
  }

  liveWorkspaceScopes.add(liveWorkspaceScope);
  return {
    tools,
    chatDirectory,
    sources,
    state,
    requireLiveScratch,
    store,
    ownedThreadId,
    readOwnedRoute,
    queue,
    recoveryProject,
    computerTasks,
    computerSessionGrants,
    previews,
    ownsSubmission,
    publish: publish && publishSubmissionMessage,
    options,
    threadCatalog,
    historyOwner,
    executionHistory,
    readLoadedExecution,

    engineCwd,
    retired,
    conversationRoutes,
    retireScratchConnection,
    newLocalChatRequired,
    composerHandles,
    connect,
    liveWorkspaceScope,
    publishTurnEvent,
    deliverTurnEvent,
    assertReviewEnabled,
    activeSession,
    boundTurn,
    boundInputTurn,
    verifySendScope,
    requestIds,
    selectedTarget,
    assertProjectRoot,
    computerWindowAvailable,
    selectedProject,
    localChatIndex,
    scopedStore,
    navigationBusy,
    discovery,
    release,
    releaseForThreadSwitch,
    sideChat,
    savedStore,
    assertIdleThread,
    resetOwnedSideChat,
    pickDirectory,
    scratchBase,
    dropScratch,
    detachScratch,
    trackWorkspaceChange,
    savedWorkspace,
    applyProjectSettings,
    launch,
    isCurrentWorkspace,
    launchCodexThread,
    sharedSideChat,
    sideConversationTools,
    mcp,
    reviews,
    releaseForegroundToolConsent,

    close: onceOnClose(async () => {
      state.windowClosed = true;
      const path = state.current?.path;
      navigationLedger?.close();
      if (!options.computerSessionGrants) computerSessionGrants.close();
      try {
        await releaseResources(
          () => state.routing?.owner.abort(),
          () => historyOwner.abort(),
          () => computerTasks.pending(),
          () => tools.close(),
          () => release(),
          () => retiringSession,
          () => discovery.releaseCatalog(),
          () => discovery.releaseAutoReviewDiagnostic(),
          () => (sharedSideChat ? undefined : sideChat.close()),
          () => (options.detachedReviews ? undefined : reviews.close()),
          () => state.routing?.done.catch(() => {}),
          () => state.loading?.catch(() => {}),
          () => previews.settled(),
          () => Promise.allSettled(threadCatalog.pendingReads()),
        );
      } finally {
        await releaseResources(
          () => {
            // Keep other processes from moving the worktree while its resources drain.
            if (path) options.worktreeRecovery?.leave(path);
          },
          () => dropScratch(),
          () => liveWorkspaceScopes.delete(liveWorkspaceScope),
          () => {
            if (!options.requestIds) requestIds.close();
          },
        );
      }
    }),
  };
}
export type WorkspaceRuntime = ReturnType<typeof createWorkspaceRuntime>;
