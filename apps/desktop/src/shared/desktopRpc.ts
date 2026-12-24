import type {
  DiagnosticsExportOptions,
  DiagnosticsExportResult,
  DiagnosticsStatus,
} from "./diagnostics.ts";
import type {
  ChildTasksRequest,
  ChildTasksSnapshot,
  StopChildTaskRequest,
} from "./conversation/childThreadStatus.ts";
import type {
  ComposerResourceRequest,
  ComposerResourceList,
  ComposerResourceTarget,
  ComposerResourceTargetRequest,
} from "./composer/composerResources.ts";
import type {
  ManagedCatalog,
  ResourceChange,
  ResourceGroup,
} from "./resources/resourceManagement.ts";
import type { MainChatPermissionMode } from "./settings/permissions.ts";
import type { DesktopPetSettings, SetDesktopPetSettings } from "./app/pets.ts";
import type { AutoReviewPrerequisites } from "./settings/autoReviewPrerequisites.ts";
import type { ComposerModel } from "./composer/composerModel.ts";
import type { SideChatProgress, SideChatRequest, SideChatResult } from "./conversation/sidechat.ts";
import type { MobilePairingControl } from "./app/mobilePairing.ts";
import type {
  HistoricalDocument,
  HistoricalDocumentRequest,
  ProjectDirectory,
  ProjectFilePreview,
  ProjectFileRequest,
} from "./workspace/projectFiles.ts";
import type { RecoveredQueueRow } from "./conversation/queueRecovery.ts";
import type { ProgrammingRequests } from "./settings/programming.ts";
import type { FileManagementRequests } from "./workspace/fileManagement.ts";
import type { McpAppRequests } from "./resources/mcpApps.ts";
import type { GitDiffSelection, GitWorktreeDiff, GitWorktreeStatus } from "./git/gitWorktree.ts";
import type {
  GitComparisonHistory,
  GitComparisonPatch,
  GitComparisonRefs,
  GitComparisonSelection,
  GitComparisonStats,
  GitComparisonTip,
} from "./git/gitComparison.ts";
import type {
  AnswerPlanQuestion,
  CancelQueuedMessage,
  DecideFileApproval,
  DecideCommandApproval,
  DesktopConversationEvent,
  EditQueuedMessage,
  InterruptTurn,
  QueueMessage,
  RestoredTurn,
  SteerTurn,
  SubmitMessage,
} from "./conversation/conversation.ts";

import type {
  Workspace,
  WorkspaceThreads,
  ThreadActionRequest,
  ThreadSelection,
  ThreadPeekRequest,
  ThreadPeekResponse,
  WorkspacePickerSelection,
  SavedProjectCatalog,
  ProjectSourceDirectoryRequest,
  UpdateProjectSourceDirectoriesRequest,
  OpenProjectTerminalRequest,
} from "./workspace/workspace.ts";

export type AgentDiagnosticsRequest =
  | { action: "read" | "enable" | "stop" | "cancelExport" }
  | ({ action: "export" } & DiagnosticsExportOptions);
export type AgentDiagnosticsResponse =
  | { kind: "status"; status: DiagnosticsStatus }
  | { kind: "export"; result: DiagnosticsExportResult };

export type WindowChromeState = { custom: boolean; maximized: boolean };
export type DesktopCatalogChanged = { workspacePath: string; scope?: "threads" | "localChats" };
type TerminalScope = { workspacePath: string; sessionId: string };
type TerminalAck = { ok: true };
type WindowAction = { params: undefined; response: void };

type WorkspaceRequest = { params: undefined; response: Workspace | null };

export type DesktopRPC = {
  bun: {
    requests: import("./workspace/projectReview.ts").ProjectReviewRequests &
      import("./app/workbenchTheme.ts").WallpaperThemeRequests & {
        listCodexProjects: {
          params: undefined;
          response: import("./workspace/workspace.ts").CodexProjectExchange;
        };
        changeCodexProject: {
          params: import("./workspace/workspace.ts").CodexProjectAction;
          response: { skipped: number };
        };
        importDesktopPet: { params: undefined; response: DesktopPetSettings };
        getDesktopPetPreview: { params: { key: string }; response: string };
        getDesktopPetSettings: {
          params: { reuseCatalog: true } | undefined;
          response: DesktopPetSettings;
        };
        setDesktopPetSettings: { params: SetDesktopPetSettings; response: DesktopPetSettings };
        toggleDesktopPet: { params: undefined; response: DesktopPetSettings };
        getWindowChromeState: { params: undefined; response: WindowChromeState };
        rendererReady: { params: { attempt: number }; response: void };
        minimizeWindow: WindowAction;
        toggleMaximizeWindow: WindowAction;
        closeWindow: WindowAction;
        getAccountQuota: {
          params: { workspacePath?: string };
          response: import("./app/usageStats.ts").AccountQuota;
        };
        getUsageStatistics: {
          params: undefined;
          response: import("./app/usageStats.ts").UsageSummary;
        };
        setUsagePricing: { params: import("./app/usageStats.ts").UsagePricing; response: boolean };
        getDesktopNotificationPreferences: {
          params: undefined;
          response: import("./app/notifications.ts").DesktopNotificationPreferences;
        };
        setDesktopNotificationPreferences: {
          params: import("./app/notifications.ts").DesktopNotificationUpdate;
          response: import("./app/notifications.ts").DesktopNotificationPreferences;
        };
        getDesktopNotices: {
          params: undefined;
          response: import("./app/notifications.ts").DesktopNotice[];
        };
        takeDesktopNoticeActivation: {
          params: import("./app/notifications.ts").DesktopTrayPreferences | undefined;
          response: import("./app/notifications.ts").DesktopActivation | null;
        };
        setNotificationWindowFocus: { params: { focused: boolean }; response: void };
        desktopPetThreadMuted: {
          params: { workspacePath: string; threadId: string; muted?: boolean };
          response: boolean;
        };
        getWorkspace: WorkspaceRequest;
        startLocalChat: {
          params: { threadId: string } | undefined;
          response: Workspace & { selectedLocalThreadId?: string | null };
        };
        listChatDirectory: {
          params: { discover: boolean };
          response: import("./workspace/workspace.ts").ChatDirectoryEntry[];
        };
        searchChatBodies: {
          params: import("./conversation/chatBodySearch.ts").ChatBodySearchRequest;
          response: import("./conversation/chatBodySearch.ts").ChatBodySearchPage;
        };
        listArchivedChats: {
          params: undefined;
          response: import("./workspace/workspace.ts").ArchivedChatList;
        };
        setChatArchived: {
          params: import("./workspace/workspace.ts").ChatArchiveRequest;
          response: void;
        };
        listSavedLocalChats: { params: undefined; response: WorkspaceThreads["threads"] };
        getMainChatPermissionModes: {
          params: { workspacePath: string };
          response: MainChatPermissionMode[];
        };
        diagnoseAutoReviewPrerequisites: {
          params: { workspacePath: string };
          response: AutoReviewPrerequisites;
        };
        getPlanModeAvailability: {
          params: { workspacePath: string };
          response: { available: boolean };
        };
        listComposerResources: { params: ComposerResourceRequest; response: ComposerResourceList };
        readComposerResourceTarget: {
          params: ComposerResourceTargetRequest;
          response: ComposerResourceTarget;
        };
        browseManagedPlugin: {
          params: { group: "market" | "plugins"; key: string; skill?: string };
          response: import("@codexbun/mobile-protocol/chats").ResourceBrowseResult;
        };
        listManagedResources: {
          params: { group: ResourceGroup; workspacePath?: string | null; refresh?: boolean };
          response: ManagedCatalog;
        };
        changeManagedResource: { params: ResourceChange; response: void };
        listMcpDirectory: {
          params: { workspacePath: string };
          response: import("./resources/mcpDirectory.ts").McpDirectoryEntry[];
        };
        getProviderSettings: {
          params: undefined;
          response: import("./settings/providerSettings.ts").ProviderSettings;
        };
        saveProviderProfile: {
          params: import("./settings/providerSettings.ts").NewProvider;
          response: import("./settings/providerSettings.ts").ProviderSettings;
        };
        discoverProviderModels: {
          params: import("./settings/providerSettings.ts").ProviderLookup;
          response: string[];
        };
        updateProviderDefault: {
          params: { id: string; model: string };
          response: import("./settings/providerSettings.ts").ProviderSettings;
        };
        selectProvider: {
          params: { id: string | null };
          response: import("./settings/providerSettings.ts").ProviderSettings;
        };
        loginWithChatGpt: {
          params: { workspacePath?: string; attempt: string };
          response: "success" | "failed" | "changed" | "busy";
        };
        cancelChatGptLogin: { params: { attempt: string }; response: void };
        getCcsFootprint: {
          params: undefined;
          response: import("./composer/composerModel.ts").CcsFootprint;
        };
        listComposerModels: {
          params: { workspacePath?: string; startup?: true; recover?: true };
          response: ComposerModel[] | import("./composer/composerModel.ts").ComposerCatalog;
        };
        listAttachedThreads: {
          params: import("./conversation/sidechat.ts").AttachedThreadQuery;
          response: import("./conversation/sidechat.ts").AttachedThreadSummary[];
        };
        readAttachedThread: {
          params: import("./conversation/sidechat.ts").AttachedHistoryQuery;
          response: import("./conversation/conversation.ts").RestoredTurn[];
        };
        sendSideChat: { params: SideChatRequest; response: SideChatResult };
        resetSideChat: {
          params: { workspacePath: string; conversationId?: string; detach?: true };
          response: void;
        };
        getProjectDirectory: { params: ProjectFileRequest; response: ProjectDirectory };
        getProjectFile: { params: ProjectFileRequest; response: ProjectFilePreview };
        openExternalHttpsLink: {
          params: { url: string; destination?: "system" | "builtin"; remember?: boolean };
          response: void;
        };
        browserTab: {
          params: import("./computer/browserTab.ts").BrowserTabCommand;
          response: void;
        };
        listOpenedSites: { params: undefined; response: string[] };
        removeOpenedSites: { params: { origins: string[] }; response: string[] };
        openComputerBrowserProfile: { params: undefined; response: void };
        getDailyChromeProfileSettings: {
          params: undefined;
          response: import("./computer/dailyChromeProfile.ts").DailyChromeProfileSettings;
        };
        setDailyChromeProfile: {
          params: { chromeProfile: string };
          response: import("./computer/dailyChromeProfile.ts").DailyChromeProfileSettings;
        };
        manageChromeTab: {
          params: import("./computer/chromeTab.ts").ChromeTabCommand;
          response: import("./computer/chromeTab.ts").ChromeTabStatus;
        };
        clearOpenedSites: { params: undefined; response: void };
        clearBrowserSiteData: { params: undefined; response: { pending: boolean } };
        manageArchivedStorage: {
          params: import("./settings/deviceStorage.ts").ArchivedStorageRequest;
          response: import("./settings/deviceStorage.ts").ArchivedStorageResult;
        };
        manageComputerStorage: {
          params: import("./computer/computerStorage.ts").ComputerStorageRequest;
          response: import("./computer/computerStorage.ts").ComputerStorageResult;
        };
        getDeviceStorage: {
          params: undefined;
          response: import("./settings/deviceStorage.ts").DeviceStorageReport;
        };
        clearSidebarCache: { params: { version: string }; response: boolean };
        listWorkspaceHooks: {
          params: { workspacePath?: string };
          response: import("./resources/hookCatalog.ts").HookCatalog;
        };
        getEffectivePolicy: {
          params: { workspacePath?: string };
          response: import("./settings/effectivePolicy.ts").EffectivePolicy;
        };
        readNativeMemory: {
          params: { workspacePath: string; threadId: string };
          response: import("./settings/effectivePolicy.ts").NativeMemorySnapshot;
        };
        revealUserCodexConfig: { params: undefined; response: boolean };
        getConfirmWindowClose: { params: undefined; response: boolean };
        setConfirmWindowClose: { params: { enabled: boolean }; response: boolean };
        setEngineOverride: {
          params: import("./settings/effectivePolicy.ts").SetEngineOverride;
          response: boolean;
        };
        getActivitySnapshot: {
          params: undefined;
          response: import("./conversation/liveActivity.ts").ActivitySnapshot;
        };
        getFullAccessAvailability: { params: undefined; response: boolean };
        getScopedComputerEnabled: { params: undefined; response: boolean };
        getActiveComputerTask: { params: undefined; response: { id: string } | null };
        stopActiveComputerTask: { params: { id: string }; response: boolean };
        cancelComputerTask: {
          params: { workspacePath: string; requestId: string };
          response: { requested: boolean };
        };
        setScopedComputerEnabled: { params: { enabled: boolean }; response: boolean };
        setFullAccessAvailability: { params: { enabled: boolean }; response: boolean };
        getProjectlessDirectory: {
          params: undefined;
          response: import("./workspace/projectlessDirectory.ts").ProjectlessDirectory;
        };
        chooseProjectlessDirectory: {
          params: import("./workspace/projectlessDirectory.ts").ChooseProjectlessDirectory;
          response: import("./workspace/projectlessDirectory.ts").ProjectlessDirectory;
        };
        chooseCodexCliPath: {
          params: import("./app/cliDiagnostic.ts").ChooseCliPath;
          response: void;
        };
        appUpdate: {
          params: import("./app/appUpdates.ts").UpdateAction;
          response: import("./app/appUpdates.ts").UpdateState;
        };
        agentDiagnostics: {
          params: AgentDiagnosticsRequest;
          response: AgentDiagnosticsResponse;
        };
        getCliUpdateState: {
          params: undefined;
          response: import("./app/cliManagement.ts").CliUpdateState;
        };
        setCliAutoUpdate: {
          params: { enabled: boolean };
          response: import("./app/cliManagement.ts").CliUpdateState;
        };
        checkCliUpdate: {
          params: undefined;
          response: import("./app/cliManagement.ts").CliUpdateState;
        };
        useSystemCli: {
          params: undefined;
          response: import("./app/cliManagement.ts").CliUpdateState;
        };
        diagnoseCodexCli: {
          params: undefined;
          response: import("./app/cliDiagnostic.ts").CliDiagnostic;
        };
        getMobilePairingState: {
          params: undefined;
          response: Awaited<ReturnType<MobilePairingControl["state"]>>;
        };
        refreshMobilePairingState: {
          params: undefined;
          response: Awaited<ReturnType<MobilePairingControl["state"]>>;
        };
        changeMobileQuickTunnel: {
          params: { action: Parameters<MobilePairingControl["changeQuickTunnel"]>[0] };
          response: { changed: true };
        };
        changeMobileLan: {
          params: Parameters<MobilePairingControl["changeLan"]>[0];
          response: { changed: true };
        };
        setMobilePairingOrigin: {
          params: { origin: string };
          response: Awaited<ReturnType<MobilePairingControl["setOrigin"]>>;
        };
        createMobilePairingInvite: {
          params: undefined;
          response: Awaited<ReturnType<MobilePairingControl["invite"]>>;
        };
        approveMobilePairing: {
          params: { code: string; allowFull?: boolean };
          response: Awaited<ReturnType<MobilePairingControl["approve"]>>;
        };
        setMobileDevicePermission: {
          params: Parameters<MobilePairingControl["setPermission"]>[0];
          response: Awaited<ReturnType<MobilePairingControl["setPermission"]>>;
        };
        setMobilePairingPersistent: {
          params: { persistent: boolean };
          response: Awaited<ReturnType<MobilePairingControl["setPersistent"]>>;
        };
        revokeMobilePairing: {
          params: undefined;
          response: Awaited<ReturnType<MobilePairingControl["revoke"]>>;
        };
        openProjectTerminal: {
          params: OpenProjectTerminalRequest;
          response: { sessionId: string };
        };
        readProjectTerminal: {
          params: TerminalScope & { cursor: number };
          response: {
            data: string;
            cursor: number;
            exited: boolean;
            exitCode: number | null;
            truncated: boolean;
          };
        };
        writeProjectTerminal: { params: TerminalScope & { data: string }; response: TerminalAck };
        resizeProjectTerminal: {
          params: TerminalScope & { cols: number; rows: number };
          response: TerminalAck;
        };
        closeProjectTerminal: { params: TerminalScope; response: TerminalAck };
        getGitWorktreeStatus: { params: { workspacePath: string }; response: GitWorktreeStatus };
        adoptWorktreeForRecovery: import("./git/worktreeRecovery.ts").WorktreeRecoveryRequests["adoptWorktreeForRecovery"];
        getWorktreeRecovery: import("./git/worktreeRecovery.ts").WorktreeRecoveryRequests["getWorktreeRecovery"];
        setWorktreeRecovery: import("./git/worktreeRecovery.ts").WorktreeRecoveryRequests["setWorktreeRecovery"];
        collectOldWorktrees: import("./git/worktreeRecovery.ts").WorktreeRecoveryRequests["collectOldWorktrees"];
        restoreWorktreeSnapshot: import("./git/worktreeRecovery.ts").WorktreeRecoveryRequests["restoreWorktreeSnapshot"];
        getWorktreeLocation: {
          params: undefined;
          response: import("./git/worktreeLocation.ts").WorktreeLocation;
        };
        chooseWorktreeLocation: {
          params: import("./git/worktreeLocation.ts").ChooseWorktreeLocation;
          response: import("./git/worktreeLocation.ts").WorktreeLocation;
        };
        getLocalChatWorktreeOptions: {
          params: { workspacePath: string };
          response: import("./git/localChatWorktree.ts").LocalChatWorktreeOptions;
        };
        createManagedWorktree: {
          params: import("./git/localChatWorktree.ts").LocalChatWorktreeRequest;
          response: import("./git/localChatWorktree.ts").CreatedManagedWorktree | null;
        };
        createLocalChatWorktree: {
          params: import("./git/localChatWorktree.ts").LocalChatWorktreeRequest;
          response: import("./git/localChatWorktree.ts").LocalChatWorktree | null;
        };
        getRegisteredGitWorktrees: { params: { workspacePath: string }; response: Workspace[] };
        archiveManagedWorktree: {
          params: { workspacePath: string; worktreePath: string };
          response: boolean;
        };
        openRegisteredGitWorktree: {
          params: { workspacePath: string; worktreePath: string };
          response: Workspace;
        };
        getGitWorktreeDiff: {
          params: {
            workspacePath: string;
            selection: GitDiffSelection;
            ignoreWhitespaceChanges?: boolean;
          };
          response: GitWorktreeDiff;
        };
        getGitComparisonRefs: { params: { workspacePath: string }; response: GitComparisonRefs };
        getGitComparisonHistory: {
          params: { workspacePath: string; tip: GitComparisonTip };
          response: GitComparisonHistory;
        };
        getGitComparisonStats: {
          params: { workspacePath: string; selection: GitComparisonSelection };
          response: GitComparisonStats;
        };
        getGitComparisonPatch: {
          params: { workspacePath: string; selection: GitComparisonSelection; path: string };
          response: GitComparisonPatch;
        };
        runBoundedGitMutation: {
          params: import("./git/gitBoundedMutation.ts").GitBoundedMutationRequest;
          response: import("./git/gitBoundedMutation.ts").GitBoundedMutationResult;
        };
        unstageGitFile: {
          params: import("./git/gitUnstage.ts").GitUnstageRequest;
          response: { unstaged: true };
        };
        listSavedProjects: { params: undefined; response: SavedProjectCatalog };
        getSidebarProjectInfo: {
          params: { workspacePath: string };
          response: { repository: string | null; registeredChats: number };
        };
        pickProjectSourceDirectory: {
          params: ProjectSourceDirectoryRequest;
          response: string | null;
        };
        updateProjectSourceDirectories: {
          params: UpdateProjectSourceDirectoriesRequest;
          response: Workspace;
        };
        removeSavedProject: {
          params: ProjectSourceDirectoryRequest;
          response: { workspace: Workspace | null };
        };
        getProjectThreads: { params: { workspacePath: string }; response: WorkspaceThreads };
        openThreadWindow: { params: { workspacePath: string; threadId: string }; response: void };
        runThreadCommand: {
          params: { workspacePath: string; threadId: string; kind: "fork" | "delete" };
          response: WorkspaceThreads;
        };
        archiveProjectChats: {
          params: { workspacePath: string; keep: string[] };
          response: WorkspaceThreads;
        };
        openInOfficialCodex: {
          params: { workspacePath: string; threadId: string };
          response: void;
        };
        openSavedProject: {
          params: { workspacePath: string; threadId?: string | null };
          response: import("./workspace/workspace.ts").ProjectRoute;
        };
        // Startup display only. The live list and route RPCs remain authoritative.
        getWorkspaceThreadSnapshot: {
          params: { workspacePath: string };
          response: WorkspaceThreads | null;
        };
        inboundAgent: {
          params: import("./conversation/externalAgents.ts").InboundAction;
          response: import("./conversation/externalAgents.ts").InboundStatus;
        };
        externalAgentSettings: {
          params: import("./conversation/externalAgents.ts").AgentConfigAction;
          response: import("./conversation/externalAgents.ts").ExternalSettings;
        };
        externalAgentTask: {
          params: import("./conversation/externalAgents.ts").ExternalAction;
          response: import("./conversation/externalAgents.ts").AgentReply;
        };
        getChildTasks: { params: ChildTasksRequest; response: ChildTasksSnapshot };
        stopChildTask: { params: StopChildTaskRequest; response: boolean };
        listWorkspaceThreads: {
          params: { workspacePath: string; repair?: boolean };
          response: WorkspaceThreads;
        };
        activateWorkspaceThread: {
          params: ThreadSelection;
          response: import("./workspace/workspace.ts").ThreadRoute;
        };
        manageChromiumBridge: {
          params: import("./computer/chromiumBridge.ts").ChromiumBridgeCommand;
          response: import("./computer/chromiumBridge.ts").ChromiumBridgeStatus;
        };
        listComputerTaskGrants: {
          params: undefined;
          response: import("./computer/computerUse.ts").ComputerTaskGrants;
        };
        promoteComputerTaskGrant: {
          params: import("./computer/computerUse.ts").ComputerTaskGrantKey;
          response: boolean;
        };
        revokeComputerTaskGrant: {
          params: import("./computer/computerUse.ts").ComputerTaskGrantKey;
          response: boolean;
        };
        listPluginGrants: {
          params: { workspacePath: string; threadId: string };
          response: { id: string; label: string }[];
        };
        revokePluginGrant: {
          params: { workspacePath: string; threadId: string; id: string };
          response: null;
        };
        editWorkspaceThread: { params: ThreadActionRequest; response: WorkspaceThreads };
        getHistoryOutput: {
          params: import("./conversation/conversation.ts").HistoryOutput;
          response: string;
        };
        getThreadOccupancy: {
          params: { workspacePath: string; threadId: string };
          response: boolean | null;
        };
        getConversationHistory: {
          params: {
            workspacePath: string;
            earlier?: { threadId: string; before: string; limit: 3 | 4 };
          };
          response:
            | RestoredTurn[]
            | {
                turns: RestoredTurn[];
                mobileEvents?: DesktopConversationEvent[];
                childRoute?: import("./workspace/workspace.ts").ChildThreadRoute;
                threadId?: string;
                modelDisplay?: import("./composer/composerModel.ts").ModelDisplay;
              };
        };
        peekWorkspaceThread: { params: ThreadPeekRequest; response: ThreadPeekResponse };
        selectWorkspace: {
          params: WorkspacePickerSelection | undefined;
          response: Workspace | null;
        };
        answerPlanQuestion: { params: AnswerPlanQuestion; response: { answered: true } };
        decideCommandApproval: { params: DecideCommandApproval; response: { answered: true } };
        decideFileApproval: { params: DecideFileApproval; response: { answered: true } };
        interruptTurn: { params: InterruptTurn; response: { requested: true } };
        steerTurn: {
          params: SteerTurn;
          response: { turnId: string } & Pick<RestoredTurn, "fileAttachments">;
        };
        stageAttachmentChunk: {
          params: import("./composer/attachmentInput").AttachmentChunk;
          response: import("./composer/attachmentInput").AttachmentAck;
        };
        queueMessage: { params: QueueMessage; response: { queuedRequestId: string } };
        cancelQueuedMessage: { params: CancelQueuedMessage; response: { cancelled: true } };
        editQueuedMessage: { params: EditQueuedMessage; response: { updated: true } };
        listRecoveredQueue: {
          params: { workspacePath: string; threadId: string };
          response: RecoveredQueueRow[];
        };
        removeRecoveredQueue: {
          params: { workspacePath: string; threadId: string; id: string };
          response: { removed: true };
        };
        startDetachedReview: {
          params: import("./composer/composerModel.ts").DetachedReviewRequest;
          response: import("./composer/composerModel.ts").DetachedReviewReceipt;
        };
        submitMessage: { params: SubmitMessage; response: { requestId: string } };
        getProjectFileEntry: FileManagementRequests["getProjectFileEntry"];
        getViewedImage: {
          params: import("./conversation/conversation.ts").ViewedImageRequest;
          response: { url: string };
        };
        getHistoricalUserImage: {
          params: { workspacePath: string; threadId: string; turnId: string; index: number };
          response: { url: string };
        };
        getHistoricalDocument: {
          params: HistoricalDocumentRequest;
          response: HistoricalDocument;
        };
        mutateProjectFile: FileManagementRequests["mutateProjectFile"];
        searchProjectIndex: FileManagementRequests["searchProjectIndex"];
        openMcpResource: McpAppRequests["openMcpResource"];
        closeMcpResource: McpAppRequests["closeMcpResource"];
        callMcpAppTool: McpAppRequests["callMcpAppTool"];
        readMcpAppResource: McpAppRequests["readMcpAppResource"];
        saveProjectFile: ProgrammingRequests["saveProjectFile"];
        openProjectFileInEditor: ProgrammingRequests["openProjectFileInEditor"];
        revealLocalLocation: { params: { path: string }; response: void };
        revealProjectFile: {
          params: { workspacePath: string; relativePath: string };
          response: void;
        };
        generateGitHubPullRequest: import("./git/githubPullRequests.ts").GitHubPullRequestGeneration;
        cancelGitHubPullRequestGeneration: import("./git/githubPullRequests.ts").CancelGitHubPullRequestGeneration;
        getRepositoryState: ProgrammingRequests["getRepositoryState"];
        startRepositoryAction: ProgrammingRequests["startRepositoryAction"];
        getProjectOperation: ProgrammingRequests["getProjectOperation"];
        cancelProjectOperation: ProgrammingRequests["cancelProjectOperation"];
        listGitHubEntries: ProgrammingRequests["listGitHubEntries"];
        getGitHubDetail: ProgrammingRequests["getGitHubDetail"];
        listProjectEnvironmentFiles: ProgrammingRequests["listProjectEnvironmentFiles"];
        previewEnvironmentFile: ProgrammingRequests["previewEnvironmentFile"];
        getDefaultEnvironment: ProgrammingRequests["getDefaultEnvironment"];
        saveDefaultEnvironment: ProgrammingRequests["saveDefaultEnvironment"];
        getProjectEnvironment: ProgrammingRequests["getProjectEnvironment"];
        saveProjectEnvironment: ProgrammingRequests["saveProjectEnvironment"];
        runEnvironmentAction: ProgrammingRequests["runEnvironmentAction"];
        cloneRepository: ProgrammingRequests["cloneRepository"];
        cancelRepositoryClone: ProgrammingRequests["cancelRepositoryClone"];
        createGitHubChat: ProgrammingRequests["createGitHubChat"];
      };
    messages: Record<never, never>;
  };
  webview: {
    requests: {
      readThreadPermission: {
        params: { workspacePath: string; threadId: string };
        response: import("./settings/permissions.ts").MainChatPermissionMode | null;
      };
      sampleThemeImage: { params: { image: string }; response: string[] };
      applyAgentTheme: { params: { id: string }; response: boolean };
      reviewHostApproval: {
        params: import("./conversation/hostApproval.ts").HostApproval;
        response: import("./conversation/hostApproval.ts").HostChoice;
      };
    };
    messages: {
      dismissHostApproval: { id: string };
      activitySnapshot: import("./conversation/liveActivity.ts").ActivitySnapshot;
      conversationEvent: DesktopConversationEvent;
      sideChatProgress: SideChatProgress;
      desktopCatalogChanged: DesktopCatalogChanged;
      desktopProviderChanged: import("./settings/providerSettings.ts").ProviderChange;
      appUpdateChanged: null;
      cliUpdateChanged: import("./app/cliManagement.ts").CliUpdateNotice;
      agentDiagnosticsChanged: DiagnosticsStatus;
      externalAgentChanged: import("./conversation/externalAgents.ts").AgentScope;
      desktopResourcesChanged: null;
      desktopNoticeAdded: import("./app/notifications.ts").DesktopNotice;
      scopedComputerChanged: { enabled: boolean };
      browserTabChanged: import("./computer/browserTab.ts").BrowserTabState;
      desktopPetChanged: Pick<DesktopPetSettings, "selectedKey" | "enabled" | "scale"> & {
        pets?: DesktopPetSettings["pets"];
      };
    };
  };
};
