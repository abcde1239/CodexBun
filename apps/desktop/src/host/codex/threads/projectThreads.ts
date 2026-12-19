import { verifiedHistoryPage, type HistoryPageRequest } from "./projectThreads/historyPages.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { ChildThreadRoute, ThreadPeekTurn } from "@shared/workspace/workspace.ts";
import { openAppServer } from "../client/appServer.ts";
import type { ArtifactReceipts } from "../turns/generatedArtifact.ts";
import { asRecord, modelDisplay } from "../turns/planMode.ts";
import { hasRecordedCompletion } from "../turns/turnTiming.ts";
import { classifyTurn } from "../turns/turnReconciliation.ts";
import type { RecoveryStatus } from "@shared/conversation/conversation.ts";
import { readHistory } from "./history.ts";
import { confirmedChildSpawns } from "../events/childThreadsCreated.ts";
import { listProjectThreads, matchesWorkspace } from "./projectThreads/discovery.ts";
import type { HistoryConnections } from "../client/historyConnections.ts";

export { fetchProjectThreadScan, fetchProjectThreads } from "./projectThreads/discovery.ts";

// Locally bound main threads are already owned by the project registry. An
// unbound thread still needs a fresh project/account-scoped discovery check.
export async function readProjectThreadHistory(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  threadId: string,
  bound: boolean,
  boundParentIds: readonly string[] = [],
  artifactReceipts?: ArtifactReceipts,
  observeModel?: (value: ReturnType<typeof modelDisplay>) => void,
  historyConnections?: HistoryConnections,
  page?: HistoryPageRequest,
  observeChildRoute?: (route: ChildThreadRoute) => void,
) {
  return readThreadHistory(
    workspace,
    binary,
    owner,
    threadId,
    bound,
    "thread-history",
    boundParentIds,
    artifactReceipts,
    observeModel,
    undefined,
    historyConnections,
    undefined,
    page,
    observeChildRoute,
  );
}

export async function readProjectTurnOutcome(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  threadId: string,
  turnId: string,
  bound: boolean,
  boundParentIds: readonly string[],
): Promise<RecoveryStatus> {
  let status: RecoveryStatus = "unknown";
  await readThreadHistory(
    workspace,
    binary,
    owner,
    threadId,
    bound,
    "thread-history",
    boundParentIds,
    undefined,
    undefined,
    {
      turnId,
      report: (value) => {
        status = value;
      },
    },
  );
  return status;
}

function spawnSourceParent(thread: unknown): string | undefined {
  const value = thread as {
    source?: { subAgent?: { thread_spawn?: { parent_thread_id?: unknown } } };
  } | null;
  const parent = value?.source?.subAgent?.thread_spawn?.parent_thread_id;
  if (isCodexThreadId(parent)) return parent;
}

export function spawnParent(thread: unknown): string | undefined {
  const parent = spawnSourceParent(thread);
  const value = thread as { parentThreadId?: unknown } | null;
  if (parent && value?.parentThreadId === parent) return parent;
}

type V1DisplayListOptions = {
  allowNullListParent: true;
  onNullListParent?: () => void;
  onAttachment?: () => void;
};

export async function listedSpawnParent(
  server: Pick<Awaited<ReturnType<typeof openAppServer>>, "request">,
  workspace: string,
  signal: AbortSignal,
  childId: string,
  options?: V1DisplayListOptions | { directParentThreadId: string },
) {
  signal.throwIfAborted();
  const directParent =
    options && "directParentThreadId" in options ? options.directParentThreadId : undefined;
  const display = options && "allowNullListParent" in options ? options : undefined;
  const page = await server.request("thread/list", {
    cwd: workspace,
    sourceKinds: ["subAgentThreadSpawn"],
    archived: false,
    currentAccountOnly: true,
    includedThreadIds: [childId],
    limit: 1,
    ...(directParent ? { parentThreadId: directParent } : {}),
  });
  const data = page?.data;
  const row =
    Array.isArray(data) && (!directParent || data.length === 1)
      ? data.find((entry: { id?: unknown } | null) => entry?.id === childId)
      : undefined;
  // The pinned engine may omit the denormalized parent value as an explicit
  // null on list rows. Only a caller that independently corroborates the child
  // read may opt in. Undefined or contradictory non-null values stay invalid.
  const parentId =
    display && row?.parentThreadId === null ? spawnSourceParent(row) : spawnParent(row);
  if (
    parentId &&
    (directParent
      ? parentId === directParent && row.attachedToThreadId === null
      : display || row.attachedToThreadId == null) &&
    row.ephemeral === false &&
    (row.archived === undefined || row.archived === false) &&
    (await matchesWorkspace(row.cwd, workspace))
  ) {
    if (row.parentThreadId === null) display?.onNullListParent?.();
    if (row.attachedToThreadId != null) display?.onAttachment?.();
    return parentId;
  }
}

// Only resolve the requested child. Prove each edge with a completed spawn in
// the parent's history and anchor it in account-scoped main-thread discovery.
// The renderer never supplies a parent, a cwd for the child, or a rollout path.
async function discoverChildThread(
  server: Awaited<ReturnType<typeof openAppServer>>,
  workspace: string,
  signal: AbortSignal,
  threadId: string,
  boundParentIds: readonly string[],
  // Without the display allowance, every V1 list receipt must be eligible
  // for continuation. Omitted attachment is legacy-compatible; non-null is not.
  listOptions?: V1DisplayListOptions,
) {
  const visited = new Set<string>();
  let childId = threadId;
  let requiredChild: string | undefined;
  let directParent: string | undefined;
  async function parentSpawned(parentId: string, child: string, expectedParent?: string) {
    const history = await readValidatedThread(server, workspace, signal, parentId);
    if (
      expectedParent === undefined
        ? "parentThreadId" in history && history.parentThreadId != null
        : spawnParent(history) !== expectedParent
    )
      return false;
    // This path is shared with send authorization and only accepts V1 spawns.
    // V2 history has its own direct-parent validation below.
    return readHistory(parentId, history.turns, { workspace, includeV2ChildSpawns: false }).some(
      (turn) =>
        turn.events.some(
          (event) => event.type === "childThreadsCreated" && event.childThreadIds.includes(child),
        ),
    );
  }
  for (let depth = 0; depth < 8 && !visited.has(childId); depth++) {
    visited.add(childId);
    const parentId = await listedSpawnParent(server, workspace, signal, childId, listOptions);
    if (!parentId || visited.has(parentId)) return;
    directParent ??= parentId;
    if (requiredChild && !(await parentSpawned(childId, requiredChild, parentId))) return;
    const roots = await listProjectThreads(
      server,
      workspace,
      signal,
      parentId,
      boundParentIds.includes(parentId),
    );
    if (roots.some((root) => root.id === parentId)) {
      if (await parentSpawned(parentId, childId)) return directParent;
      return;
    }
    requiredChild = childId;
    childId = parentId;
  }
}

// V2 requires the direct-parent index. A metadata-only read supplies a hint
// but cannot authorize a transcript. Verify every V2 edge on the way to a
// visible root (or a V1 ancestor), then corroborate the selected full read.
async function discoverV2ChildHistory(
  server: Awaited<ReturnType<typeof openAppServer>>,
  workspace: string,
  signal: AbortSignal,
  threadId: string,
  boundParentIds: readonly string[],
) {
  const visited = new Set<string>();
  async function verify(childId: string): Promise<string | undefined> {
    if (visited.size >= 8 || visited.has(childId)) return;
    visited.add(childId);
    const metadata = await readValidatedThread(server, workspace, signal, childId, false).catch(
      () => undefined,
    );
    signal.throwIfAborted();
    const parent = spawnParent(metadata);
    if (!parent || visited.has(parent) || asRecord(metadata)?.attachedToThreadId !== null) return;
    if (
      (await listedSpawnParent(server, workspace, signal, childId, {
        directParentThreadId: parent,
      })) !== parent
    )
      return;
    const roots = await listProjectThreads(
      server,
      workspace,
      signal,
      parent,
      boundParentIds.includes(parent),
    );
    const root = roots.some((entry) => entry.id === parent);
    const ancestor = root
      ? undefined
      : ((await discoverChildThread(server, workspace, signal, parent, boundParentIds, {
          allowNullListParent: true,
        })) ?? (await verify(parent)));
    if (!root && !ancestor) return;
    const history = await readValidatedThread(server, workspace, signal, parent);
    if (root ? asRecord(history)?.parentThreadId != null : spawnParent(history) !== ancestor)
      return;
    if (
      confirmedChildSpawns(history.turns, parent, new Set([childId])).get(childId)?.version === "v2"
    )
      return parent;
  }
  return verify(threadId);
}

/** Recheck exact V1 ancestry on the connection that owns the continuation. */
export async function verifySpawnedChildParent(
  server: Awaited<ReturnType<typeof openAppServer>>,
  workspace: string,
  owner: AbortSignal | undefined,
  childThreadId: string,
  boundParentIds: readonly string[],
) {
  const deadline = AbortSignal.timeout(10_000);
  const signal = owner ? AbortSignal.any([owner, deadline]) : deadline;
  const parent = await discoverChildThread(
    { ...server, request: (method, params) => server.request(method, params, signal) },
    workspace,
    signal,
    childThreadId,
    boundParentIds,
  );
  signal.throwIfAborted();
  return parent;
}

export type VerifiedChildScope = Readonly<{ threadId: string; parentThreadId: string }>;

// A send to an unbound child needs fresh V1 discovery before resuming it.
export async function verifySpawnedProjectThread(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  threadId: string,
  boundParentIds: readonly string[],
): Promise<VerifiedChildScope> {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(10_000)]);
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    purpose: "thread-history",
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const parentThreadId = await discoverChildThread(
      server,
      workspace,
      signal,
      threadId,
      boundParentIds,
    );
    signal.throwIfAborted();
    if (!parentThreadId) throw new Error("Unavailable saved child thread");
    return { threadId, parentThreadId };
  } finally {
    void server.close();
  }
}

export async function readValidatedThread(
  server: Pick<Awaited<ReturnType<typeof openAppServer>>, "request">,
  workspace: string,
  signal: AbortSignal,
  threadId: string,
  includeTurns = true,
) {
  signal.throwIfAborted();
  const thread = (await server.request("thread/read", { threadId, includeTurns }))?.thread;
  if (
    thread?.id !== threadId ||
    thread.ephemeral !== false ||
    (thread.archived !== undefined && thread.archived !== false) ||
    !(await matchesWorkspace(thread.cwd, workspace))
  )
    throw new Error("Invalid saved thread history");
  return thread;
}

async function readThreadHistory(
  workspace: string,
  binary: string | undefined,
  owner: AbortSignal,
  threadId: string,
  bound: boolean,
  purpose: "thread-history" | "thread-preview",
  boundParentIds: readonly string[] = [],
  artifactReceipts?: ArtifactReceipts,
  observeModel?: (value: ReturnType<typeof modelDisplay>) => void,
  outcome?: { turnId: string; report: (value: RecoveryStatus) => void },
  historyConnections?: HistoryConnections,
  previewScope?: { projectId?: string },
  page?: HistoryPageRequest,
  observeChildRoute?: (route: ChildThreadRoute) => void,
) {
  if (!isCodexThreadId(threadId)) throw new Error("Invalid saved thread ID");
  const signal = AbortSignal.any([owner, AbortSignal.timeout(45_000)]);
  const read = async (server: Awaited<ReturnType<typeof openAppServer>>) => {
    let v2 = false;
    let usedDisplayOnlyListReceipt = false;
    const markDisplayOnly = () => {
      usedDisplayOnlyListReceipt = true;
    };
    const v1Display: V1DisplayListOptions = {
      allowNullListParent: true,
      onNullListParent: markDisplayOnly,
      onAttachment: markDisplayOnly,
    };
    const discover = async () => {
      const rows = await listProjectThreads(
        server,
        workspace,
        signal,
        threadId,
        bound,
        previewScope?.projectId,
      );
      if (rows.some((row) => row.id === threadId)) return null;
      const parent =
        purpose === "thread-history" && !bound
          ? await discoverChildThread(
              server,
              workspace,
              signal,
              threadId,
              boundParentIds,
              v1Display,
            )
          : undefined;
      if (parent) return parent;
      if (purpose === "thread-history" && !bound && !outcome) {
        const directParent = await discoverV2ChildHistory(
          server,
          workspace,
          signal,
          threadId,
          boundParentIds,
        );
        if (directParent) {
          v2 = true;
          return directParent;
        }
      }
      throw new Error("Unavailable saved thread");
    };
    const requiresDiscovery = !bound || purpose === "thread-preview";
    const parent = requiresDiscovery ? await discover() : null;
    const windowRequest =
      page ?? (outcome && bound ? { limit: 4 as const, fresh: true } : undefined);
    let portion =
      windowRequest && !parent && purpose === "thread-history"
        ? await verifiedHistoryPage(server, workspace, threadId, bound, signal, windowRequest, () =>
            readValidatedThread(server, workspace, signal, threadId, false),
          )
        : undefined;
    // Recovery may refer to an earlier turn. Never infer its state from the latest turn.
    if (outcome && portion) {
      const seen = new Set<string>();
      while (
        portion?.before &&
        !portion.thread.turns.some((raw) => asRecord(raw)?.id === outcome.turnId)
      ) {
        if (seen.has(portion.before) || seen.size >= 12) break;
        seen.add(portion.before);
        portion = await verifiedHistoryPage(
          server,
          workspace,
          threadId,
          bound,
          signal,
          { before: portion.before, limit: 4, fresh: true },
          () => readValidatedThread(server, workspace, signal, threadId, false),
        );
        // Only the actual head can corroborate a live in-progress turn.
        if (portion) portion.thread.status = undefined;
      }
    }
    if (page?.before && !portion) throw Error("历史分页已失效。");
    const thread =
      portion?.thread ?? (await readValidatedThread(server, workspace, signal, threadId));
    // For a child route, this exact read is independent of the list projection.
    if (
      parent &&
      (spawnParent(thread) !== parent ||
        !Array.isArray(thread.turns) ||
        (v2 && asRecord(thread)?.attachedToThreadId !== null))
    )
      throw new Error("Invalid saved thread history");
    // The local engine omits a named, zero-turn chat from thread/list. The
    // validated read can establish an empty display without exposing metadata.
    if (
      bound &&
      purpose === "thread-history" &&
      !outcome &&
      thread.archived === undefined &&
      (!("parentThreadId" in thread) || thread.parentThreadId == null) &&
      Array.isArray(thread.turns) &&
      thread.turns.length === 0
    ) {
      signal.throwIfAborted();
      observeModel?.(modelDisplay(thread.model, thread.reasoningEffort));
      return [];
    }
    // Search also verifies the exact account and project again before releasing text.
    if (
      !portion &&
      (thread.archived === undefined ||
        previewScope ||
        (windowRequest && Array.isArray(thread.turns) && thread.turns.length > 0))
    ) {
      const listedParent = parent
        ? await listedSpawnParent(
            server,
            workspace,
            signal,
            threadId,
            v2 ? { directParentThreadId: parent } : v1Display,
          )
        : await discover();
      if (listedParent !== parent) throw new Error("Unavailable saved thread");
    }
    signal.throwIfAborted();
    if (outcome) {
      outcome.report(classifyTurn(thread, outcome.turnId));
      return [];
    }
    const turns = readHistory(threadId, thread.turns, { workspace, artifactReceipts });
    if (portion?.before && turns[0]) turns[0].historyBefore = portion.before;
    // The pinned engine can normalize an unloaded unfinished turn to Interrupted.
    // Do not turn that projection (or a legacy implicit Completed) into a terminal receipt
    // when users reopen a saved conversation after a process loss.
    const runtime = "status" in thread ? thread.status : undefined;
    if (
      runtime &&
      typeof runtime === "object" &&
      "type" in runtime &&
      runtime.type === "notLoaded" &&
      Array.isArray(thread.turns)
    ) {
      for (const [i, turn] of turns.entries())
        if (!hasRecordedCompletion(thread.turns[i])) turn.status = "unknown";
    }
    observeModel?.(modelDisplay(thread.model, thread.reasoningEffort));
    if (parent) {
      // A permissive display receipt cannot enable the explicit V1 send path.
      observeChildRoute?.({
        parentThreadId: parent,
        continuation:
          v2 || usedDisplayOnlyListReceipt || asRecord(thread)?.attachedToThreadId != null
            ? "history-only"
            : "read-only",
      });
    }
    return turns;
  };
  if (bound && purpose === "thread-history" && !outcome && historyConnections)
    return historyConnections.read({ workspace, binary, signal }, read);
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    purpose,
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return await read(server);
  } finally {
    // Shutdown is bounded by the adapter and must not delay displaying a validated snapshot.
    if (purpose === "thread-history") void server.close();
    else await server.close();
  }
}

export async function readProjectThreadPreview(
  workspace: string,
  binary: string | undefined,
  signal: AbortSignal,
  threadId: string,
  bound: boolean,
  scope?: { projectId?: string },
): Promise<ThreadPeekTurn[]> {
  const history = await readThreadHistory(
    workspace,
    binary,
    signal,
    threadId,
    bound,
    "thread-preview",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    scope,
  );
  return history.map(({ turnId, prompt, imageCount, events }) => ({
    turnId,
    prompt,
    ...(imageCount === undefined ? {} : { imageCount }),
    replies: events.flatMap((event) =>
      event.type === "message" && event.itemId !== undefined
        ? [{ id: event.itemId, text: event.text }]
        : [],
    ),
  }));
}
