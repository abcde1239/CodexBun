import { randomUUID } from "node:crypto";
import type { InterruptTurn } from "@shared/conversation/conversation.ts";
import type { DesktopChildReceipt } from "@shared/settings/programming.ts";
import type { WorkspacePickerSelection } from "@shared/workspace/workspace.ts";
import { DesktopToolError, type DesktopToolRequest } from "../../platform/toolContract.ts";
import { releaseResources } from "../../platform/storage/resourceCleanup.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import type { PausedQueueBackups } from "../turns/messageQueue.ts";
import { createWindowWorkspace } from "../createWindowWorkspace.ts";

export type WindowWorkspace = ReturnType<typeof createWindowWorkspace>;
type Route = Pick<InterruptTurn, "workspacePath" | "threadId">;
type Pin = Route & { discovered: boolean };
type BackgroundChat = {
  path: string;
  prompt: string;
  onEvent(message: import("@shared/conversation/conversation.ts").DesktopConversationEvent): void;
};
export type Lane = {
  background?: BackgroundChat;
  host: WindowWorkspace;
  pick: (
    paths: string[],
    selection?: WorkspacePickerSelection,
  ) => ReturnType<WindowWorkspace["selectWorkspace"]>;
  pin?: Pin;
  closing?: Promise<void>;
  mobileReaders: number;
  mobileBackground?: boolean;
};

// Includes the foreground, retained turns, and transports still shutting down.
const MAX_LANES = 4;
const MOBILE_GRANT_IDLE_MS = 5 * 60_000;
export const busyMessage = "窗口忙碌，请等待当前操作结束。";
export const staleTurnMessage = "当前项目或回合已切换，未发送消息。";

export function sameRoute(
  route: Route | undefined,
  workspacePath: string,
  threadId: string | null,
) {
  return route?.workspacePath === workspacePath && route.threadId === threadId;
}

type LaneArgs = Parameters<typeof createWindowWorkspace>;
type Dependencies = {
  index: ThreadStore;
  conversationOptions: NonNullable<LaneArgs[1]>;
  historyConnections: NonNullable<NonNullable<LaneArgs[1]>["historyConnections"]>;
  windowThreadScans: NonNullable<NonNullable<LaneArgs[1]>["windowThreadScans"]>;
  requestIds: NonNullable<NonNullable<LaneArgs[1]>["requestIds"]>;
  reviews: NonNullable<NonNullable<LaneArgs[1]>["detachedReviews"]>;
  publish: LaneArgs[2];
  scratchBase: LaneArgs[4];
  confirmGitUnstage: LaneArgs[5];
  launchCodexThread: LaneArgs[6];
  confirmBoundedGitMutation: LaneArgs[7];
  composerHandles: NonNullable<LaneArgs[8]>;
  sideChat: NonNullable<LaneArgs[9]>;
  resolveWorktreeParent: LaneArgs[10];
  windowState: {
    assertOpen(this: void): void;
    closed(): boolean;
    navigating(): boolean;
    epoch(): number;
  };
};

export function createWindowLanes({
  index,
  conversationOptions,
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
  windowState,
}: Dependencies) {
  const lanes = new Set<Lane>();
  // Retiring a lane must not discard content that the window offered for manual recovery.
  const pausedQueueBackups: PausedQueueBackups = new Map();
  let idleMobile:
    | {
        lane: Lane;
        expired: boolean;
        timer: ReturnType<typeof setTimeout>;
        unsubscribe: () => void;
      }
    | undefined;
  const assertOpen = windowState.assertOpen;
  let selected = makeLane(true);

  function retained(workspacePath: string, threadId: string | null) {
    return [...lanes].find(
      (lane) => lane !== selected && !lane.closing && sameRoute(lane.pin, workspacePath, threadId),
    );
  }

  function pinnedCatalog(pin: Pin, live = index.projectThreads(pin.workspacePath)) {
    if (live.overrides?.some((row) => row.id === pin.threadId && row.archivedTitle !== undefined))
      throw new Error("此会话已归档，请先恢复。");
    if (!pin.discovered && !live.threads.some((row) => row.id === pin.threadId))
      throw new Error("此会话已不属于当前项目。");
    return { ...live, activeThreadId: pin.threadId };
  }

  function makeLane(initial: boolean, background?: BackgroundChat): Lane {
    let lane: Lane;
    let picked: string[] = [];
    function writable<A extends unknown[], R>(write: (...params: A) => R) {
      return (...params: A): R => {
        assertOpen();
        if (lane.pin) throw new Error("后台会话不能更改项目选择。");
        return write(...params);
      };
    }
    const scoped: ThreadStore = {
      ...index,
      lastWorkspace: () => (initial ? index.lastWorkspace() : null),
      projectThreads(path, options) {
        // Always consult the real store for enrollment, canonical-root and archive checks.
        const live = index.projectThreads(path, options);
        if (lane.pin?.workspacePath === path) return pinnedCatalog(lane.pin, live);
        if (lane.background?.path === path) return { ...live, activeThreadId: null };
        // Another host may change the persisted default. Do not connect a second
        // transport to a conversation this window already retains.
        if (
          !windowState.navigating() &&
          lane === selected &&
          lane.host.getWorkspace()?.path === path &&
          retained(path, live.activeThreadId)
        )
          throw new Error("此会话正在后台运行，请重新打开此会话。");
        return live;
      },
      select: writable(index.select.bind(index)),
      updateProjectSourceDirectories: writable(index.updateProjectSourceDirectories),
      removeSavedProject: writable(index.removeSavedProject),
      registerCreatedWorktree: writable(index.registerCreatedWorktree),
      archiveProject: writable((path: string) => index.archiveProject(path)),
      activate: writable(index.activate.bind(index)),
      commitRoute: writable(index.commitRoute.bind(index)),
      bind(path, threadId, title) {
        if (!lane.background) return writable(index.bind.bind(index))(path, threadId, title);
        if (lane.background.path !== path || lane.pin || lane.closing)
          throw new Error("后台聊天通道已切换。");
        assertOpen();
        index.registerMobileThread(
          path,
          threadId,
          lane.background.prompt.replace(/\s+/g, " ").trim(),
        );
        lane.pin = { workspacePath: path, threadId, discovered: false };
        try {
          conversationOptions.onDesktopCatalogChanged?.(path, "threads");
        } catch {
          // The thread is already registered.
        }
      },
      editProjectThread: writable(index.editProjectThread.bind(index)),
    };
    const host = createWindowWorkspace(
      async () => picked,
      {
        ...conversationOptions,
        historyConnections,
        windowThreadScans,
        requestIds,
        pausedQueueBackups,
        desktopForegroundEpoch: () =>
          !windowState.closed() && !windowState.navigating() && lane === selected
            ? windowState.epoch()
            : undefined,
        sideProjectCurrent: (path) =>
          !windowState.closed() && selected?.host.getWorkspace()?.path === path,
        desktopManagementStore: index,
        detachedReviews: reviews,
        startDesktopChild,
        onEvent(event) {
          if (
            !windowState.closed() &&
            lane.host.concurrency.state().owner?.threadId === event.threadId
          )
            conversationOptions.onEvent(event);
        },
      },
      (publish || background) &&
        ((message) => {
          if (
            windowState.closed() ||
            lane.closing ||
            (lane.pin && lane.pin.workspacePath !== message.workspacePath)
          )
            return;
          if ("threadId" in message.event) {
            const owner = lane.host.concurrency.state().owner;
            if (
              !owner ||
              owner.threadId !== message.event.threadId ||
              owner.workspacePath !== message.workspacePath ||
              owner.requestId !== message.requestId
            )
              return;
          }
          background?.onEvent(message);
          publish?.(message);
        }),
      scoped,
      scratchBase,
      confirmGitUnstage,
      launchCodexThread,
      confirmBoundedGitMutation,
      composerHandles,
      sideChat,
      resolveWorktreeParent,
    );
    lane = {
      mobileReaders: 0,
      background,
      host,
      pick(paths, selection) {
        picked = paths;
        return host.selectWorkspace(selection).finally(() => {
          picked = [];
        });
      },
    };
    lanes.add(lane);
    host.concurrency.onIdle(() => {
      if (lane.pin || lane.background) {
        // An actual turn restarts the idle lease. Resource reads do not.
        clearIdleMobile(lane);
        releaseIdleMobileLane(lane);
      }
    });
    return lane;
  }

  function assertRoutable(lane: Lane) {
    // An expired lane may still be draining mobile resource readers. Do not let
    // callers send on it or promote it to the foreground while it drains.
    if (idleMobile?.lane === lane && idleMobile.expired) throw new Error(busyMessage);
  }

  function clearIdleMobile(lane: Lane) {
    if (idleMobile?.lane !== lane) return;
    clearTimeout(idleMobile.timer);
    idleMobile.unsubscribe();
    idleMobile = undefined;
  }

  function retire(lane: Lane) {
    clearIdleMobile(lane);
    return (lane.closing ??= lane.host.close().finally(() => lanes.delete(lane)));
  }

  async function startDesktopChild(
    path: string,
    prompt: string,
    signal: AbortSignal,
    dispatch?: Pick<DesktopToolRequest, "enableDispatchTracking" | "markDispatched">,
  ) {
    dispatch?.enableDispatchTracking?.();
    assertOpen();
    signal.throwIfAborted();
    if (lanes.size >= MAX_LANES) throw new DesktopToolError("busy");
    index.projectThreads(path, { forNavigation: true });
    const requestId = randomUUID();
    const receipt = Promise.withResolvers<DesktopChildReceipt>();
    let createdThreadId: string | undefined;
    let rejectedBeforeSend = false;
    const lane = makeLane(false, {
      path,
      prompt,
      onEvent({ requestId: id, workspacePath, event }) {
        if (id !== requestId || workspacePath !== path) return;
        if (event.type === "thread") createdThreadId = event.threadId;
        if (event.type === "turn") receipt.resolve({ threadId: event.threadId, started: true });
        if (event.type === "error")
          rejectedBeforeSend =
            event.submissionRejected === true && !event.confirmedFailure && !event.recoveryStatus;
      },
    });
    const abort = () => {
      if (lane !== selected) void retire(lane).catch(() => {});
      receipt.reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const done = lane.host.concurrency.startBackgroundChat(path, requestId, prompt, () => {
        assertOpen();
        signal.throwIfAborted();
        dispatch?.markDispatched?.();
      });
      const settle = (error?: unknown) => {
        const threadId = createdThreadId ?? lane.pin?.threadId;
        if (!threadId) {
          receipt.reject(error ?? new Error("未能创建后台聊天。"));
          return;
        }
        // Thread creation is not evidence that turn/start was accepted or rejected.
        receipt.resolve(
          rejectedBeforeSend ? { threadId, started: false } : { threadId, delivery: "unconfirmed" },
        );
      };
      void done.then(
        () => settle(),
        (error: unknown) => {
          settle(error);
          if (lane !== selected) void retire(lane).catch(() => {});
        },
      );
      return await receipt.promise;
    } catch (error) {
      if (lane !== selected) void retire(lane).catch(() => {});
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  function selectLane(next: Lane) {
    const previous = selected;
    selected = next;
    clearIdleMobile(next);
    next.mobileBackground = false;
    next.pin = undefined;
    next.background = undefined;
    if (previous.host.concurrency.state().busy) previous.host.concurrency.detachForegroundTools();
    else void retire(previous).catch(() => {});
  }

  function mobileLane(workspacePath: string, threadId: string) {
    assertOpen();
    const current = selected;
    const pinned = retained(workspacePath, threadId);
    if (pinned?.pin) {
      assertRoutable(pinned);
      const workspace = pinned.host.getWorkspace();
      if (!workspace || workspace.path !== workspacePath) throw new Error(staleTurnMessage);
      if (workspace.kind !== "projectless") {
        pinnedCatalog(pinned.pin);
        return pinned;
      }
    }
    let displayed;
    try {
      if (!windowState.navigating()) displayed = current.host.mobileSelection();
    } catch {
      /* Blank or unrestored foreground. */
    }
    if (displayed?.path === workspacePath && displayed.id === threadId) return current;
    if (lanes.size >= MAX_LANES) throw new Error(busyMessage);
    const catalog = index.projectThreads(workspacePath, { forNavigation: true });
    const lane = makeLane(false);
    lane.mobileBackground = true;
    lane.pin = {
      workspacePath,
      threadId,
      discovered: !catalog.threads.some((row) => row.id === threadId),
    };
    try {
      lane.host.concurrency.prepareMobileThread(workspacePath, threadId);
      return lane;
    } catch (error) {
      void retire(lane).catch(() => {});
      throw error;
    }
  }
  function releaseIdleMobileLane(lane: Lane) {
    if (
      windowState.closed() ||
      lane === selected ||
      lane.closing ||
      lane.mobileReaders ||
      lane.host.concurrency.state().busy
    )
      return;
    if (idleMobile?.lane === lane && !idleMobile.expired) return;
    if (lane.mobileBackground && lane.pin?.threadId && !idleMobile) {
      const expire = () => {
        if (idleMobile?.lane !== lane) return;
        idleMobile.expired = true;
        releaseIdleMobileLane(lane);
      };
      const { workspacePath, threadId } = lane.pin;
      const unsubscribe = lane.host.concurrency.watchComputerSessionGrant(
        workspacePath,
        threadId,
        expire,
      );
      if (unsubscribe) {
        const timer = setTimeout(expire, MOBILE_GRANT_IDLE_MS);
        timer.unref();
        idleMobile = { lane, expired: false, timer, unsubscribe };
        return;
      }
    }
    void retire(lane).catch(() => {});
  }

  function activeLane(target: Route & { requestId: string }, turnId?: string) {
    assertOpen();
    for (const lane of lanes) {
      if (lane.closing || (lane !== selected && !lane.pin)) continue;
      const owner = lane.host.concurrency.state().owner;
      if (
        owner?.workspacePath === target?.workspacePath &&
        owner &&
        owner.threadId === target.threadId &&
        owner.requestId === target.requestId &&
        (turnId === undefined || owner.turnId === turnId)
      )
        return lane.host;
    }
    throw new Error(staleTurnMessage);
  }

  function turnLane(target: InterruptTurn) {
    if (!target?.turnId) throw new Error(staleTurnMessage);
    return activeLane(target, target.turnId);
  }

  function threadLane(target: Route) {
    assertOpen();
    // Queue rows and cancelable previews keep their original request/turn even
    // across FIFO transfer. The lane validates that full original tuple.
    return (retained(target?.workspacePath, target?.threadId) ?? selected).host;
  }

  return {
    get selected() {
      return selected;
    },
    atCapacity: () => lanes.size >= MAX_LANES,
    hasProjectPin(workspacePath: string | undefined, includeClosing = true) {
      return [...lanes].some(
        (lane) =>
          (includeClosing || !lane.closing) &&
          lane.pin?.workspacePath === workspacePath &&
          !!lane.pin,
      );
    },
    localThread(threadId: string) {
      return [...lanes].find(
        (lane) =>
          !lane.closing &&
          lane.pin?.threadId === threadId &&
          lane.host.getWorkspace()?.kind === "projectless",
      );
    },
    pinFor: (host: WindowWorkspace) => [...lanes].find((lane) => lane.host === host)?.pin,
    makeLane,
    retire,
    retained,
    pinnedCatalog,
    selectLane,
    mobileLane,
    releaseIdleMobileLane,
    assertRoutable,
    markMobileTurnStarted: clearIdleMobile,
    activeLane,
    turnLane,
    threadLane,
    async close() {
      try {
        await releaseResources(...[...lanes].map((lane) => () => retire(lane)));
      } finally {
        pausedQueueBackups.clear();
      }
    },
  };
}
