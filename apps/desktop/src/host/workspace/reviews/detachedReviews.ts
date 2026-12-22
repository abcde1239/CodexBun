import { conversationInstructions } from "../turns/conversationInstructions.ts";
import { randomUUID } from "node:crypto";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type {
  DetachedReviewReceipt,
  DetachedReviewRequest,
} from "@shared/composer/composerModel.ts";
import type { DesktopConversationEvent, RestoredTurn } from "@shared/conversation/conversation.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import { openConversation, type ConversationOptions } from "../../codex/client/conversation.ts";
import { verifiedReviewTarget, reviewTitle } from "../../codex/turns/reviewTarget.ts";

export type DetachedReviewEvent = DesktopConversationEvent & { detachedReview: RestoredTurn };

// Windows share the project catalog. A second window can open the new thread while
// its owning transport is still running. Keep only the review items for that read.
const running = new Map<string, { path: string; turn: RestoredTurn }>();
const starting = new Map<string, string>();

export function runningReview(path: string, threadId: string | null) {
  const row = threadId && running.get(threadId);
  return row && row.path === path ? row.turn : undefined;
}

export function projectHasRunningReview(path: string) {
  return (
    [...starting.values()].includes(path) || [...running.values()].some((row) => row.path === path)
  );
}

export function createDetachedReviews(
  options: Pick<ConversationOptions, "binary" | "onUsage"> & {
    publish?: (message: DetachedReviewEvent) => void;
    catalogChanged?: (path: string, scope: "threads") => void;
    worktreeRecovery?: Pick<
      ReturnType<typeof import("../worktrees/worktreeRecovery.ts").createWorktreeRecovery>,
      "enter" | "leave"
    >;
  },
) {
  const lifetime = new AbortController();
  const jobs = new Set<Promise<void>>();
  return {
    start(input: DetachedReviewRequest, store: ThreadStore, assertOrigin: () => void) {
      lifetime.signal.throwIfAborted();
      assertOrigin();
      if (jobs.size >= 4) throw new Error("请等待一个独立审查结束后再开始。");
      const { workspacePath, originThreadId } = input;
      const target = verifiedReviewTarget(input.target);
      const prompt = reviewTitle(target);
      const requestId = randomUUID();
      const receipt = Promise.withResolvers<DetachedReviewReceipt>();
      const startup = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, startup.signal]);
      const timeout = setTimeout(() => startup.abort(), 60_000);
      async function run() {
        let session: Awaited<ReturnType<typeof openConversation>> | undefined;
        let reservedThreadId: string | undefined;
        let live: RestoredTurn | undefined;
        let leased = false;
        function publish(event: DesktopConversationEvent["event"]) {
          if (!live) return;
          // A detached review survives a subscriber or catalog refresh failure.
          try {
            options.publish?.({ workspacePath, requestId, event, detachedReview: { ...live } });
          } catch (error) {
            console.warn("Could not publish an independent review update", error);
          }
        }
        function refreshCatalog() {
          try {
            options.catalogChanged?.(workspacePath, "threads");
          } catch (error) {
            console.warn("Could not notify the independent review catalog", error);
          }
        }
        try {
          if (options.worktreeRecovery) {
            options.worktreeRecovery.enter(workspacePath);
            leased = true;
          }
          const link = store.savedProjectSettings?.(workspacePath)?.codexLink;
          session = await openConversation({
            instructions: conversationInstructions,
            binary: options.binary,
            onUsage: options.onUsage,
            ...(link?.shareThreads ? { projectId: link.projectId } : {}),
            workspace: workspacePath,
            requireCanonicalWorkspace: true,
            persistentReview: true,
            mode: "read-only",
            signal,
            onEvent(event) {
              if (!session || event.threadId !== session.threadId || !("turnId" in event)) return;
              const reviewThreadId = session.threadId;
              if (event.type === "turn" && !live) {
                signal.throwIfAborted();
                // Only expose an entry after both the policy and review/start receipts.
                store.registerMobileThread(workspacePath, reviewThreadId, prompt);
                live = {
                  threadId: reviewThreadId,
                  turnId: event.turnId,
                  prompt,
                  status: "unknown",
                  startedAtMs: event.startedAtMs,
                  liveReviewRequestId: requestId,
                  events: [],
                };
                running.set(reviewThreadId, { path: workspacePath, turn: live });
                clearTimeout(timeout);
                receipt.resolve({
                  workspacePath,
                  originThreadId,
                  reviewThreadId,
                  requestId,
                  turnId: event.turnId,
                });
                refreshCatalog();
              }
              if (!live || live.turnId !== event.turnId) return;
              if (event.type === "toolDetail" && event.toolType === "review") {
                // enteredReviewMode and exitedReviewMode are complete item snapshots.
                live.events = [
                  ...live.events
                    .filter((e) => "itemId" in e && e.itemId !== event.itemId)
                    .slice(-3),
                  event,
                ];
              } else if (event.type === "completed" || event.type === "interrupted") {
                live.status = event.type;
                live.durationMs = event.durationMs;
              } else if (event.type !== "turn") {
                return;
              }
              publish(event);
            },
          });
          signal.throwIfAborted();
          assertOrigin();
          const { threadId } = session;
          if (
            !isCodexThreadId(threadId) ||
            threadId === originThreadId ||
            starting.has(threadId) ||
            running.has(threadId) ||
            store.projectThreads(workspacePath).threads.some((row) => row.id === threadId)
          )
            throw new Error("引擎没有返回新的独立审查会话。");
          starting.set(threadId, workspacePath);
          reservedThreadId = threadId;
          await session.sendMessage(prompt, undefined, { review: target });
        } catch (cause) {
          receipt.reject(cause);
          publish({ type: "error", message: "未能确认独立审查结果，请重新读取会话记录。" });
        } finally {
          clearTimeout(timeout);
          if (reservedThreadId) starting.delete(reservedThreadId);
          if (live) running.delete(live.threadId);
          try {
            await session?.close();
          } finally {
            try {
              if (leased) options.worktreeRecovery?.leave(workspacePath);
            } finally {
              if (live) refreshCatalog();
            }
          }
        }
      }
      const job = run();
      jobs.add(job);
      void job.then(
        () => jobs.delete(job),
        () => jobs.delete(job),
      );
      return receipt.promise;
    },
    async close() {
      lifetime.abort();
      await Promise.allSettled(jobs);
    },
  };
}
