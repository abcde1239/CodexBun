import {
  turnErrorStatus,
  type DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";
import type { Snapshot, State } from "@codexbun/mobile-protocol";
import { validAlias } from "@codexbun/mobile-protocol";
import { isAbsolute, relative } from "node:path";

// Opt in to the next acknowledged turn in one explicitly named project, never to a feed.
export function observeShare(
  project: string,
  device: string,
  task: string,
  publish: (value: Snapshot) => void,
) {
  const shareId = crypto.randomUUID();
  const approvals = new Set<string>();
  let owner: { request: string; thread: string; turn: string } | undefined;
  let revision = 0;
  let previous: State | undefined;
  let ended = false;
  return ({ workspacePath, requestId, event }: DesktopConversationEvent) => {
    if (ended || relative(project, workspacePath) !== "") return;
    if (!owner && event.type === "turn")
      owner = { request: requestId, thread: event.threadId, turn: event.turnId };
    if (
      !owner ||
      owner.request !== requestId ||
      ("threadId" in event && event.threadId !== owner.thread) ||
      ("turnId" in event && event.turnId !== owner.turn)
    )
      return;
    let state: State;
    switch (event.type) {
      case "turn":
        state = approvals.size ? "awaitingApproval" : "running";
        break;
      case "commandApprovalRequested":
      case "fileApprovalRequested":
        approvals.add(event.approvalKey);
        state = "awaitingApproval";
        break;
      case "commandApprovalClosed":
      case "fileApprovalClosed":
        approvals.delete(event.approvalKey);
        state = approvals.size ? "awaitingApproval" : "running";
        break;
      case "completed":
      case "interrupted":
        state = event.type;
        ended = true;
        break;
      case "error":
        state = turnErrorStatus(event);
        ended = true;
        break;
      default:
        return;
    }
    if (state === previous) return;
    previous = state;
    publish({ shareId, revision: ++revision, updatedAt: Date.now(), state, device, task });
  };
}

export function createMobilePublisher(env: NodeJS.ProcessEnv) {
  const token = env.MOBILE_HOST_TOKEN;
  // Codex and project tools must not inherit relay credentials.
  delete env.MOBILE_HOST_TOKEN;
  delete env.MOBILE_READ_TOKEN;
  if (!env.MOBILE_SERVER_URL) return;
  const { MOBILE_PROJECT: project, MOBILE_DEVICE_ALIAS: device, MOBILE_TASK_ALIAS: task } = env;
  const url = URL.canParse(env.MOBILE_SERVER_URL) ? new URL(env.MOBILE_SERVER_URL) : null;
  if (
    !url ||
    url.pathname !== "/host" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    !(
      url.protocol === "wss:" ||
      (url.protocol === "ws:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    ) ||
    !token ||
    !/^[A-Za-z0-9_-]{32,128}$/.test(token) ||
    !project ||
    !isAbsolute(project) ||
    !validAlias(device) ||
    !validAlias(task)
  ) {
    console.warn("Mobile sharing disabled: invalid relay, credential, project or alias.");
    return;
  }
  let closed = false;
  let latest: Snapshot | undefined;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  function flush() {
    if (!latest) return;
    try {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(latest));
        return;
      }
      if (socket?.readyState === WebSocket.CONNECTING) return;
      // The shared desktop tsconfig selects DOM typings; this constructor runs only in Bun.
      const HostSocket = WebSocket as typeof WebSocket &
        (new (url: URL, options: Bun.WebSocketOptions) => WebSocket);
      const next = new HostSocket(url!, { headers: { Authorization: `Bearer ${token}` } });
      socket = next;
      next.onopen = () => {
        if (socket === next) flush();
      };
      next.onerror = () => next.close();
    } catch {
      socket?.close();
    }
  }
  return {
    observe: observeShare(project, device, task, (value) => {
      if (closed) return;
      latest = value;
      timer ??= setInterval(flush, 5000);
      flush();
    }),
    close() {
      closed = true;
      clearInterval(timer);
      latest = undefined;
      socket?.close();
      socket = undefined;
    },
  };
}
