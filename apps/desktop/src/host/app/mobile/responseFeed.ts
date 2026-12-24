import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { ThreadStore } from "../../workspace/threads/store/threadStore.ts";
import { isArchived, type ThreadCatalog } from "../../workspace/threads/store/catalog.ts";
import {
  legacyResponse,
  type ResponseFeed,
  type ResponseStatus,
} from "@codexbun/mobile-protocol/notifications";
import {
  defaultDesktopNotifications,
  shouldNotify,
  noticeStatus,
} from "@shared/app/notifications.ts";

export function responseFeed(
  store: Pick<ThreadStore, "savedPaths" | "projectThreads"> &
    Partial<Pick<ThreadStore, "savedProjectSettings">>,
  preferences = () => defaultDesktopNotifications,
) {
  const instance = crypto.randomUUID();
  const pending = new Map<string, { thread: string; turn: string }>();
  const events: {
    path: string;
    thread: string;
    sequence: number;
    status: ResponseStatus;
    subagent?: true;
    computer?: true;
  }[] = [];
  let latest = 0;
  const seen = new Set<string>();

  function sharedComputerThread(path: string, thread: string, catalog: ThreadCatalog) {
    return (
      catalog.threads.some(({ id }) => id === thread) ||
      (catalog.activeThreadId === thread &&
        store.savedProjectSettings?.(path)?.codexLink?.shareThreads !== false)
    );
  }

  return {
    observe(
      { requestId, workspacePath: path, event }: DesktopConversationEvent,
      desktopFocused = false,
    ) {
      const request = JSON.stringify([path, requestId]);
      if (event.type === "turn") {
        pending.set(request, { thread: event.threadId, turn: event.turnId });
        if (pending.size > 256) pending.delete(pending.keys().next().value!);
        return;
      }
      const status = noticeStatus(event);
      if (!status) return;
      const engineRoute = pending.get(request);
      const computer =
        event.type === "commandApprovalRequested" && event.computerApproval !== undefined;
      let route = engineRoute;
      if (computer) {
        const { threadId, turnId } = event;
        if (
          !isCodexThreadId(threadId) ||
          (engineRoute && (threadId !== engineRoute.thread || turnId !== engineRoute.turn))
        )
          return;
        try {
          if (!store.savedPaths().includes(path)) return;
          const catalog = store.projectThreads(path);
          if (isArchived(catalog, threadId) || !sharedComputerThread(path, threadId, catalog))
            return;
        } catch {
          return;
        }
        route = { thread: threadId, turn: turnId };
      }
      if (
        !route ||
        ("threadId" in event && event.threadId !== route.thread) ||
        ("turnId" in event && event.turnId !== route.turn)
      )
        return;
      if (!computer && legacyResponse(status) && event.type !== "subAgentCompleted")
        pending.delete(request);
      const key = JSON.stringify([
        path,
        requestId,
        route.turn,
        status,
        event.type === "subAgentCompleted"
          ? event.itemId
          : "approvalKey" in event
            ? event.approvalKey
            : "questionKey" in event
              ? event.questionKey
              : "",
      ]);
      if (seen.has(key)) return;
      seen.add(key);
      if (seen.size > 500) seen.delete(seen.values().next().value!);
      const child = event.type === "subAgentCompleted";
      if (!shouldNotify(preferences(), status, desktopFocused, child)) return;
      events.push({
        path,
        thread: route.thread,
        sequence: ++latest,
        status,
        ...(child && { subagent: true as const }),
        ...(computer && { computer: true as const }),
      });
      if (events.length > 256) events.shift();
    },
    delegated(
      path: string,
      thread: string,
      event: "completed" | "failed" | "question" | "auth",
      desktopFocused = false,
    ) {
      const status = event === "auth" ? "question" : event;
      if (!isCodexThreadId(thread) || !shouldNotify(preferences(), status, desktopFocused, true))
        return;
      events.push({ path, thread, status, sequence: ++latest, subagent: true });
      if (events.length > 256) events.shift();
    },
    snapshot(extended = true): ResponseFeed {
      const paths = new Set(store.savedPaths());
      const catalogs = new Map<string, ThreadCatalog>();
      const visible: ResponseFeed["events"] = [];
      for (const { path, thread, sequence, status, subagent, computer } of events) {
        if (!paths.has(path) || (!extended && (!legacyResponse(status) || subagent))) continue;
        try {
          let catalog = catalogs.get(path);
          if (!catalog) {
            catalog = store.projectThreads(path);
            catalogs.set(path, catalog);
          }
          if (
            isArchived(catalog, thread) ||
            ((computer || subagent) && !sharedComputerThread(path, thread, catalog))
          )
            continue;
          visible.push({ sequence, status, ...(subagent && { subagent }) });
        } catch {
          // A project can become unavailable between the registry and catalog reads.
        }
      }
      return { instance, latest, events: visible };
    },
  };
}
