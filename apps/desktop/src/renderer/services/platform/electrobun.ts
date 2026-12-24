import { newerActivity } from "@shared/conversation/liveActivity.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { publishCliUpdate } from "./cliUpdateNotice";
import { publishProvider } from "../composer/providerEvents";
import { publishResourceChange } from "../composer/resourceEvents";
import { publishDesktopNotice } from "./desktopNoticeStore";
import { publishSideChatProgress } from "../conversations/sidechatProgress";
import { publishDesktopCatalogChanged } from "../workspaces/desktopCatalog";
import type { DesktopRPC } from "@shared/desktopRpc.ts";
import { readThreadPermission } from "../permissions/threadPermission";
import { dismissHostApproval, reviewHostApproval } from "./hostApprovals";

export const isDesktop =
  typeof window !== "undefined" &&
  Number.isInteger(window.__electrobunWebviewId) &&
  typeof window.__electrobun?.receiveMessageFromHost === "function" &&
  typeof window.__electrobunHostBridge?.postMessage === "function";

type ActivitySnapshot = DesktopRPC["webview"]["messages"]["activitySnapshot"];
const activityListeners = new Set<(snapshot: ActivitySnapshot) => void>();
export function subscribeActivity(listener: (snapshot: ActivitySnapshot) => void) {
  const receive = newerActivity(listener);
  activityListeners.add(receive);
  void getDesktopRpc()
    .then((rpc) => rpc.request.getActivitySnapshot())
    .then((snapshot) => {
      if (activityListeners.has(receive)) receive(snapshot);
    })
    .catch(() => {});
  return () => {
    activityListeners.delete(receive);
  };
}
const conversationListeners = new Set<(message: DesktopConversationEvent) => void>();
export type DesktopPetChanged = DesktopRPC["webview"]["messages"]["desktopPetChanged"];
const desktopPetListeners = new Set<(message: DesktopPetChanged) => void>();

export function subscribeConversation(listener: (message: DesktopConversationEvent) => void) {
  conversationListeners.add(listener);
  return () => {
    conversationListeners.delete(listener);
  };
}

export function subscribeDesktopPetChanged(listener: (message: DesktopPetChanged) => void) {
  desktopPetListeners.add(listener);
  return () => {
    desktopPetListeners.delete(listener);
  };
}

type ThemeRequests = Pick<
  DesktopRPC["webview"]["requests"],
  "sampleThemeImage" | "applyAgentTheme"
>;
type ThemeHandlers = {
  [Method in keyof ThemeRequests]: (
    params: ThemeRequests[Method]["params"],
  ) => Promise<ThemeRequests[Method]["response"]>;
};

let themeHandlers: ThemeHandlers | undefined;

export function registerDesktopThemeHandlers(handlers: ThemeHandlers) {
  themeHandlers = handlers;
}

function getThemeHandlers() {
  if (!themeHandlers) throw new Error("Desktop theme handlers have not been registered.");
  return themeHandlers;
}

async function connect() {
  const { Electroview } = await import("electrobun/view");
  const rpc = Electroview.defineRPC<DesktopRPC>({
    maxRequestTime: 5_000,
    handlers: {
      requests: {
        sampleThemeImage: (params) => getThemeHandlers().sampleThemeImage(params),
        applyAgentTheme: (params) => getThemeHandlers().applyAgentTheme(params),
        reviewHostApproval,
        readThreadPermission: ({ workspacePath, threadId }) =>
          readThreadPermission(workspacePath, threadId),
      },
      messages: {
        dismissHostApproval,
        desktopProviderChanged: publishProvider,
        cliUpdateChanged: publishCliUpdate,
        appUpdateChanged: () => {
          window.dispatchEvent(new Event("codexbun-app-update"));
        },
        agentDiagnosticsChanged: (detail) => {
          window.dispatchEvent(new CustomEvent("codexbun-agent-diagnostics", { detail }));
        },
        externalAgentChanged: (detail) => {
          window.dispatchEvent(new CustomEvent("external-agent-change", { detail }));
        },
        desktopResourcesChanged: publishResourceChange,
        desktopNoticeAdded: publishDesktopNotice,
        scopedComputerChanged: (detail) => {
          window.dispatchEvent(new CustomEvent("codexbun-scoped-computer", { detail }));
        },
        browserTabChanged: (detail) => {
          window.dispatchEvent(new CustomEvent("codexbun-browser-state", { detail }));
        },
        desktopCatalogChanged: publishDesktopCatalogChanged,
        desktopPetChanged(message) {
          for (const listener of desktopPetListeners) listener(message);
        },
        sideChatProgress: publishSideChatProgress,
        activitySnapshot(snapshot) {
          for (const listener of activityListeners) listener(snapshot);
        },
        conversationEvent(message) {
          for (const listener of conversationListeners) listener(message);
        },
      },
    },
  });
  const bridge = window.__electrobun;
  const receiveHost = bridge?.receiveMessageFromHost;
  const receiveBun = bridge?.receiveMessageFromBun;
  try {
    new Electroview({ rpc });
  } catch (error) {
    // Restore the preload receivers if construction installed them before it failed.
    if (bridge && window.__electrobun === bridge && receiveHost && receiveBun) {
      bridge.receiveMessageFromHost = receiveHost;
      bridge.receiveMessageFromBun = receiveBun;
    }
    throw error;
  }
  // The request proxy treats a Promise lookup of "then" as an RPC method.
  return rpc;
}

let connection: ReturnType<typeof connect> | undefined;

export function getDesktopRpc() {
  if (connection) return connection;
  const pending = connect();
  connection = pending;
  void pending.catch(() => {
    if (connection === pending) connection = undefined;
  });
  return pending;
}
