import type { HistoryConnections } from "../../codex/client/historyConnections.ts";
import type { WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { fetchProjectThreadScan, fetchProjectThreads } from "../../codex/threads/projectThreads.ts";
import {
  fetchIndexedThreads,
  listProjectThreadScan,
  startWindowProjectThreadScan,
} from "../../codex/threads/projectThreads/discovery.ts";
import type { ThreadStore } from "./store/threadStore.ts";

type ThreadRows = WorkspaceThreads["threads"];
export type ManagementThreadCatalog = WorkspaceThreads & {
  partialReason?: "engine_discovery_failed" | "engine_scan_limit";
};
type Discovery = Pick<ManagementThreadCatalog, "threads" | "partialReason">;
type LocalCatalog = ReturnType<ThreadStore["projectThreads"]>;
export function isArchivedRoute(local: LocalCatalog, id: string | null) {
  return (
    id !== null &&
    local.overrides?.some((entry) => entry.id === id && entry.archivedTitle !== undefined) === true
  );
}
export function rejectArchivedRoute(local: LocalCatalog, id: string | null) {
  if (isArchivedRoute(local, id)) throw new Error("此会话已归档，请先恢复。");
}

export function mergeThreads(local: LocalCatalog, discovered: ThreadRows = []): WorkspaceThreads {
  const ids = new Set(discovered.map((row) => row.id));
  const overrides = new Map(local.overrides?.map((entry) => [entry.id, entry] as const));
  const threads: ThreadRows = [];
  const archivedThreads: ThreadRows = [];
  for (const row of [...discovered, ...local.threads.filter((row) => !ids.has(row.id))]) {
    const override = overrides.get(row.id);
    if (override?.archivedTitle === undefined)
      threads.push(override?.title === undefined ? row : { ...row, title: override.title });
  }
  for (const { id, title, archivedTitle } of overrides.values()) {
    if (archivedTitle !== undefined) archivedThreads.push({ id, title: title ?? archivedTitle });
  }
  return {
    activeThreadId: local.activeThreadId,
    threads,
    ...(archivedThreads.length ? { archivedThreads } : {}),
  };
}

// Ordinary sidebar and foreground reads use the same engine query. Each catalog
// still owns its store checks and can release its lease independently.
export function createWindowThreadScans(binary: string | undefined) {
  type Scan = { owner: AbortController; promise: Promise<ThreadRows>; readers: number };
  const inFlight = new Map<string, Scan>();
  const resources = new Set<Promise<void>>();
  const shutdown = new AbortController();
  let capacity = Promise.withResolvers<void>();
  // Reserve a slot until close settles, even if the rows have already been delivered.
  const maxResources = 4;

  async function start(workspace: string, projectId: string | undefined, owner: AbortSignal) {
    const signal = AbortSignal.any([owner, shutdown.signal]);
    signal.throwIfAborted();
    if (resources.size >= maxResources) {
      const cancelled = Promise.withResolvers<never>();
      const abort = () => cancelled.reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      try {
        while (resources.size >= maxResources)
          await Promise.race([capacity.promise, cancelled.promise]);
      } finally {
        signal.removeEventListener("abort", abort);
      }
      signal.throwIfAborted();
    }

    const { rows, settled } = startWindowProjectThreadScan(workspace, binary, signal, projectId);
    const resource = settled
      .catch(() => {})
      .finally(() => {
        resources.delete(resource);
        capacity.resolve();
        capacity = Promise.withResolvers<void>();
      });
    resources.add(resource);
    return await rows;
  }

  async function read(workspace: string, projectId: string | undefined, signal: AbortSignal) {
    signal.throwIfAborted();
    shutdown.signal.throwIfAborted();
    const key = JSON.stringify([workspace, projectId]);
    let scan = inFlight.get(key);
    if (!scan) {
      const owner = new AbortController();
      const created: Scan = {
        owner,
        promise: start(workspace, projectId, owner.signal).finally(() => {
          if (inFlight.get(key) === created) inFlight.delete(key);
        }),
        readers: 0,
      };
      inFlight.set(key, created);
      scan = created;
    }
    scan.readers++;
    const cancelled = Promise.withResolvers<never>();
    const abort = () => cancelled.reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    try {
      const rows = await Promise.race([scan.promise, cancelled.promise]);
      signal.throwIfAborted();
      shutdown.signal.throwIfAborted();
      return rows;
    } finally {
      signal.removeEventListener("abort", abort);
      if (--scan.readers === 0 && inFlight.get(key) === scan) {
        inFlight.delete(key);
        scan.owner.abort();
      }
    }
  }

  return {
    read,
    async close() {
      shutdown.abort();
      await Promise.all(resources);
    },
  };
}

export function createThreadCatalog(
  savedStore: () => ThreadStore,
  binary: string | undefined,
  lifetime: AbortSignal,
  windowScans?: ReturnType<typeof createWindowThreadScans>,
) {
  const threadLists = new Map<string, Promise<ThreadRows>>();
  const managementLists = new Map<string, Promise<Discovery>>();
  const threadRows = new Map<string, { scope: string | undefined; rows: ThreadRows }>();
  function scope(path: string, settings = savedStore().savedProjectSettings?.(path)) {
    const link = settings?.codexLink;
    return link && (link.shareThreads ? link.projectId : "");
  }
  function describe(workspacePath: string): WorkspaceThreads {
    const local = savedStore().projectThreads(workspacePath);
    const catalogScope = scope(workspacePath);
    const cached = threadRows.get(workspacePath);
    const rows = cached && cached.scope === catalogScope ? cached.rows : undefined;
    return {
      ...mergeThreads(local, rows),
      ...(catalogScope !== undefined && { catalogScope }),
    };
  }

  async function readProjectThreads(
    workspacePath: string,
    shareWindowScan = false,
    repair = false,
  ): Promise<WorkspaceThreads> {
    savedStore().projectThreads(workspacePath);
    const link = savedStore().savedProjectSettings?.(workspacePath)?.codexLink;
    if (link && !link.shareThreads) {
      threadRows.delete(workspacePath);
      return describe(workspacePath);
    }
    const shared = !repair && shareWindowScan && windowScans?.read;
    const key = JSON.stringify([workspacePath, link?.projectId, !!shared, repair]);
    let listing = threadLists.get(key);
    if (!listing) {
      listing = (
        repair
          ? fetchProjectThreads(
              workspacePath,
              binary,
              lifetime,
              undefined,
              undefined,
              false,
              link?.projectId,
            )
          : shared
            ? shared(workspacePath, link?.projectId, lifetime)
            : fetchIndexedThreads(workspacePath, binary, lifetime, link?.projectId)
      )
        // A missing/incompatible engine must not hide locally bound chats or block new chat.
        .catch(() => [])
        .finally(() => threadLists.delete(key));
      threadLists.set(key, listing);
    }
    const rows = await listing;
    if (scope(workspacePath) !== link?.projectId)
      return readProjectThreads(workspacePath, shareWindowScan, repair);
    threadRows.delete(workspacePath);
    threadRows.set(workspacePath, { scope: link?.projectId, rows });
    if (threadRows.size > 24) threadRows.delete(threadRows.keys().next().value!);
    return describe(workspacePath);
  }

  async function readManagementThreads(
    workspacePath: string,
    owner?: AbortSignal,
    mobile?: { pool: HistoryConnections; indexed: boolean },
  ): Promise<ManagementThreadCatalog> {
    const signal = owner ? AbortSignal.any([owner, lifetime]) : lifetime;
    signal.throwIfAborted();
    savedStore().projectThreads(workspacePath, { forNavigation: true });
    const link = savedStore().savedProjectSettings?.(workspacePath)?.codexLink;
    if (link && !link.shareThreads) return mergeThreads(savedStore().projectThreads(workspacePath));
    const key = JSON.stringify([workspacePath, link?.projectId, mobile?.indexed]);
    // Mobile lists share the bridge's read-only lease. Cleanup belongs to the pool, not the response.
    const scan = () => {
      if (mobile && !owner) {
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
        return mobile.pool.read({ workspace: workspacePath, binary, signal: deadline }, (server) =>
          listProjectThreadScan(
            server,
            workspacePath,
            deadline,
            undefined,
            false,
            link?.projectId,
            false,
            mobile.indexed,
          ),
        );
      }
      return fetchProjectThreadScan(
        workspacePath,
        binary,
        signal,
        undefined,
        owner ? "thread-preview" : undefined,
        false,
        link?.projectId,
      );
    };
    const discover = () =>
      scan()
        .then(({ threads, reachedScanLimit }): Discovery => ({
          threads,
          ...(reachedScanLimit ? { partialReason: "engine_scan_limit" } : {}),
        }))
        .catch((): Discovery => ({ threads: [], partialReason: "engine_discovery_failed" }));
    // A cancellable tool call owns its discovery process. Shared callers must
    // not inherit another caller's abort signal.
    let listing = owner ? discover() : managementLists.get(key);
    if (!listing) {
      listing = discover().finally(() => managementLists.delete(key));
      managementLists.set(key, listing);
    }
    const { threads, partialReason } = await listing;
    signal.throwIfAborted();
    if (scope(workspacePath) !== link?.projectId) {
      if (owner) throw new Error("Project chat sharing changed during discovery");
      return readManagementThreads(workspacePath, undefined, mobile);
    }
    return {
      ...mergeThreads(savedStore().projectThreads(workspacePath, { forNavigation: true }), threads),
      ...(partialReason ? { partialReason } : {}),
    };
  }

  async function verifyDiscoveredThread(workspacePath: string, id: string, signal: AbortSignal) {
    const link = savedStore().savedProjectSettings?.(workspacePath)?.codexLink;
    if (link && !link.shareThreads) throw new Error("此项目已关闭共享会话列表。");
    const matches = await (
      link
        ? fetchProjectThreads(workspacePath, binary, signal, id, undefined, false, link.projectId)
        : fetchProjectThreads(workspacePath, binary, signal, id)
    ).catch(() => []);
    if (!matches.some((row) => row.id === id))
      throw new Error("Unknown or unavailable Codex thread in this project");
  }

  return {
    describe,
    readProjectThreads,
    readManagementThreads,
    verifyDiscoveredThread,
    forgetRow(path: string, id: string) {
      const cached = threadRows.get(path);
      if (cached) cached.rows = cached.rows.filter((row) => row.id !== id);
    },
    cachedRows: (
      workspacePath: string,
      settings?: ReturnType<ThreadStore["savedProjectSettings"]>,
    ) => {
      const cached = threadRows.get(workspacePath);
      return cached && cached.scope === scope(workspacePath, settings) ? cached.rows : undefined;
    },
    pendingReads: () => [...threadLists.values(), ...managementLists.values()],
  };
}
