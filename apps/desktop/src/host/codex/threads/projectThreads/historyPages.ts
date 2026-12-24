import { scheduleExpiry } from "../../../platform/expiry.ts";
import { createHash } from "node:crypto";
import type { openAppServer } from "../../client/appServer.ts";
import { hasRecordedCompletion } from "../../turns/turnTiming.ts";
import { listProjectThreads } from "./discovery.ts";

export type HistoryPageRequest = { before?: string; limit: 1 | 3 | 4; fresh?: boolean };
type Engine = Awaited<ReturnType<typeof openAppServer>>;
type Page = { turns: unknown[]; before?: string };
// Opaque references never expose the engine cursor or accept a caller-supplied engine cursor.
const cursors = new Map<string, { threadId: string; workspace: string; cursor: string }>();
function remember(workspace: string, threadId: string, cursor: string) {
  const key = createHash("sha256")
    .update(JSON.stringify([workspace, threadId, cursor]))
    .digest("hex");
  cursors.delete(key);
  cursors.set(key, { workspace, threadId, cursor });
  if (cursors.size > 2048) cursors.delete(cursors.keys().next().value!);
  return key;
}

// Page locations are hints, not attachment grants. Every use rechecks ownership and turn ID.
const locations = new Map<string, HistoryPageRequest>();
export function historyLocation(workspace: string, threadId: string, turnId: string) {
  const hint = locations.get(JSON.stringify([workspace, threadId, turnId]));
  return hint && (!hint.before || cursors.has(hint.before)) ? hint : undefined;
}
function locate(workspace: string, threadId: string, request: HistoryPageRequest, page: Page) {
  for (const raw of page.turns) {
    const key = JSON.stringify([workspace, threadId, (raw as { id: string }).id]);
    locations.delete(key);
    locations.set(key, { before: request.before, limit: request.limit, fresh: true });
    if (locations.size > 2048) locations.delete(locations.keys().next().value!);
  }
}

// Keep only raw engine data, never workspace handles, approvals or projected attachment receipts.
// An engine lease is scoped to the executable, workspace, account and configuration stamps.
const caches = new WeakMap<
  Engine,
  Map<string, { updated: number; expires: number; data: string; size: number }>
>();
function save(engine: Engine, key: string, updated: number, page: Page, ttl: number) {
  const data = JSON.stringify(page),
    size = Buffer.byteLength(data);
  if (size > 2 * 1024 * 1024) return;
  const cache = caches.get(engine) ?? new Map();
  cache.delete(key);
  cache.set(key, { updated, expires: performance.now() + ttl, data, size });
  let bytes = 0;
  for (const item of cache.values()) bytes += item.size;
  while (cache.size > 8 || bytes > 8 * 1024 * 1024) {
    const first = cache.keys().next().value!;
    bytes -= cache.get(first)!.size;
    cache.delete(first);
  }
  caches.set(engine, cache);
  scheduleExpiry(cache);
}

// Different page sizes can refer to the same anchor. A late read must not
// restore cached data invalidated by a newer refresh at that anchor.
const writers = new WeakMap<Engine, Map<string, symbol>>();

export async function verifiedHistoryPage<
  T extends { updatedAt?: unknown; parentThreadId?: unknown; status?: unknown; id: string },
>(
  server: Engine,
  workspace: string,
  threadId: string,
  bound: boolean,
  signal: AbortSignal,
  request: HistoryPageRequest,
  readMetadata: () => Promise<T>,
  // Attached threads are hidden from the ordinary catalog and need a separate ownership receipt.
  verifyScope?: () => Promise<{ updatedAt?: number } | undefined>,
): Promise<{ thread: T & { turns: unknown[] }; before?: string } | undefined> {
  const marker = request.before === undefined ? undefined : cursors.get(request.before);
  if (
    request.before !== undefined &&
    (!marker || marker.threadId !== threadId || marker.workspace !== workspace)
  )
    throw Error("历史分页已失效，请刷新。");
  signal.throwIfAborted();
  const anchor = JSON.stringify([workspace, threadId, request.before]);
  const key = `${anchor}:${request.limit}`;
  const active = writers.get(server) ?? new Map<string, symbol>();
  writers.set(server, active);
  const token = Symbol();
  active.set(anchor, token);
  if (request.fresh) {
    const previous = caches.get(server);
    for (const size of [1, 3, 4]) previous?.delete(`${anchor}:${size}`);
  }
  try {
    const verify =
      verifyScope ??
      (async () =>
        (await listProjectThreads(server, workspace, signal, threadId, bound)).find(
          (row) => row.id === threadId,
        ));
    const row = await verify();
    signal.throwIfAborted();
    // Named empty chats and child chats need the existing dedicated identity checks.
    if (!row) {
      if (marker) throw Error("Unavailable history page");
      return;
    }
    const meta = await readMetadata();
    signal.throwIfAborted();
    if (meta.id !== threadId || meta.parentThreadId != null)
      throw Error("Invalid history identity");
    const updated = row.updatedAt;
    const cacheable =
      !request.fresh &&
      updated !== undefined &&
      meta.updatedAt === updated &&
      updated * 1000 < Date.now() - 2000 &&
      (meta.status as { type?: unknown } | undefined)?.type === "notLoaded";
    const cache = caches.get(server),
      hit = cache?.get(key);
    let page: Page;
    let nextCursor: string | undefined;
    let ttl = 0;
    const reused = cacheable && hit && hit.updated === updated && hit.expires > performance.now();
    if (reused) {
      page = JSON.parse(hit.data);
      cache!.delete(key);
      cache!.set(key, hit);
    } else {
      if (active.get(anchor) === token) cache?.delete(key);
      const result = await server
        .request(
          "thread/turns/list",
          {
            threadId,
            limit: request.limit,
            sortDirection: "desc",
            itemsView: "full",
            ...(marker ? { cursor: marker.cursor } : {}),
          },
          signal,
        )
        .catch((e: unknown) => {
          if (
            !marker &&
            e instanceof Error &&
            /method not found|unknown method|unsupported method/i.test(e.message)
          )
            return null;
          throw e;
        });
      signal.throwIfAborted();
      if (result === null) return;
      const next = result?.nextCursor,
        data = result?.data;
      if (
        !Array.isArray(data) ||
        data.length > request.limit ||
        data.some(
          (t) =>
            !t ||
            t.itemsView !== "full" ||
            !Array.isArray(t.items) ||
            typeof t.id !== "string" ||
            !t.id.trim(),
        ) ||
        new Set(data.map((t) => t.id)).size !== data.length ||
        (next != null &&
          (typeof next !== "string" ||
            !next ||
            next.length > 4096 ||
            next === marker?.cursor ||
            !data.length))
      )
        throw Error("Invalid history page");
      nextCursor = next ?? undefined;
      page = { turns: [...data].reverse() };
      // A persisted interruption can lack timing. Reuse only its display payload briefly;
      // recovery requests always pass fresh and still require independent completion evidence.
      if (cacheable && data.length > 0) {
        if (
          data.every(
            (t) =>
              ["completed", "failed", "interrupted"].includes(t.status) && hasRecordedCompletion(t),
          )
        )
          ttl = 6000;
        else if (request.limit === 1 && data[0].status === "interrupted") ttl = 2000;
      }
    }
    const confirmed = await verify();
    signal.throwIfAborted();
    if (!confirmed) throw Error("History changed while reading");
    // A live thread can advance during a valid page read. Never serve a stale cache hit.
    if (
      confirmed.updatedAt !== updated ||
      (reused && (cache?.get(key) !== hit || (page.before && !cursors.has(page.before))))
    ) {
      if (reused)
        return verifiedHistoryPage(
          server,
          workspace,
          threadId,
          bound,
          signal,
          { ...request, fresh: true },
          readMetadata,
          verifyScope,
        );
      ttl = 0;
    }
    if (nextCursor) page.before = remember(workspace, threadId, nextCursor);
    if (active.get(anchor) === token) {
      if (ttl && updated !== undefined) save(server, key, updated, page, ttl);
      locate(workspace, threadId, request, page);
    }
    return { thread: { ...meta, turns: page.turns }, before: page.before };
  } finally {
    if (active.get(anchor) === token) active.delete(anchor);
  }
}
