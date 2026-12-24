import type { ReadExecutionObserver } from "../../orchestration/execution/observation.ts";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { preferredApprovalMode } from "@shared/settings/permissions.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import type { DesktopNotificationPreferences } from "@shared/app/notifications.ts";
import { availableSendPolicies } from "../../codex/turns/permissionAdapter.ts";
import { createHistoryConnections } from "../../codex/client/historyConnections.ts";
import { createArtifactReceipts } from "../../codex/turns/artifactReceipts.ts";
import {
  fetchComposerResources,
  type createComposerResourceHandles,
} from "../../codex/resources/composerResources.ts";
import type { ThreadStore } from "../../workspace/threads/store/threadStore.ts";
import { createThreadCatalog } from "../../workspace/threads/threadCatalog.ts";
import type { createConcurrentWindowWorkspace } from "../../workspace/lanes/concurrentWindowWorkspace.ts";
import { releaseResources } from "../../platform/storage/resourceCleanup.ts";
import { chatBridge, type MobileChatBridge } from "./chatBridge.ts";
import { mobileCreation } from "./creation.ts";
import { listenChatBridge } from "./listenChatBridge.ts";
import { mobileServiceEnvironment } from "./managedService.ts";
import { managedPairingModes } from "./managedPairingModes.ts";
import { createMobilePublisher } from "./mobilePublisher.ts";
import { createMobilePairingControl } from "./pairingControl.ts";

type BridgeOptions = {
  workspace: ReturnType<typeof createConcurrentWindowWorkspace>;
  store: ThreadStore;
  composerHandles: ReturnType<typeof createComposerResourceHandles>;
  binary?: string;
  signal: AbortSignal;
  userData: string;
  fullAccessAvailable: () => boolean;
  readCollaborators?: Parameters<typeof chatBridge>[0]["readCollaborators"];
  readThreadPermission: NonNullable<Parameters<typeof chatBridge>[0]["readThreadPermission"]>;
  publish: (message: DesktopConversationEvent) => void;
  loadModels: NonNullable<Parameters<typeof chatBridge>[5]>;
  catalogChanged: NonNullable<Parameters<typeof chatBridge>[7]>;
  notificationPreferences: () => DesktopNotificationPreferences;
  desktopFocused: () => boolean;
  readExecutionObserver?: ReadExecutionObserver;
};

export function createDesktopMobileRuntime() {
  // A supplied key is reserved for a separately managed pairing service.
  const externalKey = process.env.CODEXBUN_MOBILE_BRIDGE_KEY;
  const bridgeKey = externalKey ?? randomBytes(32).toString("hex");
  delete process.env.CODEXBUN_MOBILE_BRIDGE_KEY;
  const env = mobileServiceEnvironment(bridgeKey);
  const publisher = createMobilePublisher(process.env);
  const historyConnections = createHistoryConnections();
  const managed = managedPairingModes(env);
  let stoppingService: Promise<void> | undefined;
  let bridge: MobileChatBridge | undefined;
  let listener: ReturnType<typeof listenChatBridge>;
  let bridgeUnavailable = false;
  const pairing = createMobilePairingControl(
    env,
    () =>
      bridgeUnavailable
        ? "本机会话桥接无法启动，请检查是否有其他 CodexBun 正在运行。"
        : managed.status(),
    externalKey ? undefined : managed,
  );
  return {
    pairing,
    attach({
      workspace,
      store,
      composerHandles,
      binary,
      signal,
      userData,
      fullAccessAvailable,
      readCollaborators,
      readThreadPermission,
      publish,
      loadModels,
      catalogChanged,
      notificationPreferences,
      desktopFocused,
      readExecutionObserver,
    }: BridgeOptions) {
      if (bridgeKey) {
        const mobileThreads = createThreadCatalog(() => store, binary, signal);
        const artifactReceipts = createArtifactReceipts(
          join(userData, "generated-artifact-receipts.sqlite"),
        );
        bridge = chatBridge(
          {
            ...workspace,
            answerPlanQuestion: workspace.answerPlanQuestion,
            attachmentDirectory: join(userData, "composer-attachments"),
            fileIndexDirectory: join(homedir(), ".codexbun", "file-index"),
            fullAccessAvailable,
            readCollaborators,
            getMobileThreads: (path, repair) =>
              mobileThreads.readManagementThreads(path, undefined, {
                pool: historyConnections,
                indexed: !repair,
              }),
            resolveMobileBrowse: (path, handle) => composerHandles.resolve(path, [handle])[0]!,
            async listGlobalMobileResources(kind) {
              const catalog = await fetchComposerResources(kind, homedir(), binary, signal);
              signal.throwIfAborted();
              return composerHandles.expose(null, catalog);
            },
            async readThreadPermission(path, threadId) {
              return (
                (await readThreadPermission(path, threadId)) ??
                preferredApprovalMode(availableSendPolicies()) ??
                "read-only"
              );
            },
          },
          store,
          publish,
          binary,
          (path, binary, signal, id, bound, parents, artifacts, observeModel, _pool, page) =>
            workspace.readProjectCheckHistory(
              path,
              binary,
              signal,
              id,
              bound,
              parents,
              artifacts ?? artifactReceipts,
              observeModel,
              historyConnections,
              page,
            ),
          loadModels,
          mobileCreation(join(homedir(), "CodexBun Projects"), store, binary, signal),
          catalogChanged,
          join(userData, "mobile-operations.sqlite"),
          notificationPreferences,
          desktopFocused,
        );
        listener = listenChatBridge(
          bridgeKey,
          bridge,
          undefined,
          pairing.commitOperation,
          readExecutionObserver,
        );
      }
      bridgeUnavailable = !listener;
    },
    startService() {
      if (!externalKey && listener && !stoppingService) managed.start();
    },
    stopService(this: void) {
      return (stoppingService ??= Promise.resolve().then(async () => {
        if ((await managed.close()) === "unconfirmed")
          throw new Error("未确认本机配对服务已退出。");
      }));
    },
    get approvals() {
      return bridgeUnavailable ? undefined : bridge?.approvals;
    },
    observeStatus(message: DesktopConversationEvent) {
      publisher?.observe(message);
    },
    delegated(path: string, thread: string, status: "completed" | "failed" | "question" | "auth") {
      bridge?.delegated(path, thread, status);
    },
    observeChats(message: DesktopConversationEvent) {
      bridge?.observe(message);
    },
    close: () =>
      releaseResources(
        () => listener?.stop(true),
        () => bridge?.close(),
        () => historyConnections.close(),
        () => publisher?.close(),
      ),
  };
}
