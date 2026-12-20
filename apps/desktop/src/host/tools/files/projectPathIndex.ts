import { inspectProjectPath, walkProjectFiles } from "../../platform/files/projectFiles.ts";
import type { FileIndexResult } from "@shared/workspace/fileManagement.ts";

const cacheTtlMs = 5000;
// Beyond the hot window, reuse large snapshots only for verified visible hits.
// Do not slide the deadline: external additions must eventually affect ranking.
const verifiedHitTtlMs = 30_000;
const largeSnapshotSize = 1_000;
const maxCachedProjects = 4;
const maxIndexedPaths = 20_000;
const matchLimit = 12;

type IndexedPath = { path: string; folded: string; basenameAt: number };
type PathSnapshot = { paths: IndexedPath[]; updatedAt: number };
type PathScan = {
  owner: AbortSignal;
  done: Promise<PathSnapshot>;
  invalidated: boolean;
  waiters: number;
};

async function scanPaths(cwd: string, signal: AbortSignal): Promise<PathSnapshot> {
  const paths: IndexedPath[] = [];
  for await (const { path } of walkProjectFiles(cwd, signal, "paths")) {
    const folded = path.toLowerCase();
    paths.push({ path, folded, basenameAt: folded.lastIndexOf("/") + 1 });
    if (paths.length === maxIndexedPaths) break;
  }
  signal.throwIfAborted();
  return { paths, updatedAt: Date.now() };
}

function literalRanker(needle: string) {
  if (needle.includes("/")) {
    const segments = needle.split("/").filter(Boolean);
    // Escaped input and slash-bounded wildcards match consecutive segment prefixes.
    const segmentPrefix = segments.length
      ? new RegExp(
          `(?:^|/)${segments.map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("[^/]*/")}${needle.endsWith("/") ? "[^/]*/" : ""}`,
          "u",
        )
      : undefined;
    const nested = `/${needle}`;
    return ({ folded }: IndexedPath) => {
      if (folded === needle) return 0;
      if (folded.startsWith(needle)) return 1;
      if (folded.includes(nested)) return 2;
      if (segmentPrefix?.test(folded)) return 3;
      return folded.includes(needle) ? 4 : -1;
    };
  }
  return ({ folded, basenameAt }: IndexedPath) => {
    const first = folded.indexOf(needle);
    if (first < 0) return -1;
    const inName = first >= basenameAt ? first : folded.indexOf(needle, basenameAt);
    if (inName === basenameAt) return needle.length === folded.length - basenameAt ? 0 : 1;
    if (inName >= 0) return 2;
    let rank = 5;
    for (let at = first; at >= 0; at = folded.indexOf(needle, at + needle.length)) {
      if (at !== 0 && folded[at - 1] !== "/") continue;
      if (folded[at + needle.length] === "/") return 3;
      rank = 4;
    }
    return rank;
  };
}

function fuzzyBasenameRank({ folded, basenameAt }: IndexedPath, needle: string) {
  if (folded[basenameAt] !== needle[0]) return -1;
  // Admit sparse omissions near the start of the basename, but never cross an extension.
  const gapLimit = Math.min(4, needle.length >> 1);
  const end = Math.min(folded.length, basenameAt + needle.length + gapLimit);
  let matched = 1;
  for (let at = basenameAt + 1; at < end && folded[at] !== "."; at++) {
    if (folded[at] === needle[matched] && ++matched === needle.length)
      return at + 1 - basenameAt - needle.length;
  }
  // A single adjacent swap in an otherwise literal basename prefix is also a near miss.
  let mismatch = 1;
  while (mismatch < needle.length && folded[basenameAt + mismatch] === needle[mismatch]) mismatch++;
  return mismatch + 1 < needle.length &&
    folded[basenameAt + mismatch] === needle[mismatch + 1] &&
    folded[basenameAt + mismatch + 1] === needle[mismatch] &&
    folded.startsWith(needle.slice(mismatch + 2), basenameAt + mismatch + 2)
    ? 0
    : -1;
}

function rankPaths(snapshot: PathSnapshot, needle: string): FileIndexResult {
  const best: { path: string; rank: number }[] = [];
  let total = 0;
  function collect(path: string, rank: number) {
    if (rank < 0) return;
    total++;
    // Keep only the best twelve; ties are independent of filesystem enumeration order.
    const last = best[matchLimit - 1];
    if (last && (rank > last.rank || (rank === last.rank && path >= last.path))) return;
    const before = best.findIndex(
      (hit) => rank < hit.rank || (rank === hit.rank && path < hit.path),
    );
    if (before === -1) best.push({ path, rank });
    else {
      best.splice(before, 0, { path, rank });
      if (best.length > matchLimit) best.pop();
    }
  }
  const ranker = literalRanker(needle);
  for (const entry of snapshot.paths) collect(entry.path, ranker(entry));
  // Explicit paths, extensions, digits, and short queries must not drift to a similar name.
  if (!total && /^[a-z]{4,32}$/u.test(needle)) {
    for (const entry of snapshot.paths) collect(entry.path, fuzzyBasenameRank(entry, needle));
  }
  return {
    matches: best.map(({ path }) => ({ path })),
    total,
    indexed: snapshot.paths.length,
    excludedContents: 0,
    updatedAt: snapshot.updatedAt,
  };
}

export function createProjectPathIndex() {
  // Large projects use the first eligible paths in walk order. Cache even a
  // partial scan so typing another character never forces it to walk again.
  const cache = new Map<string, PathSnapshot>();
  const scans = new Map<string, PathScan>();
  const expirations = new Map<string, ReturnType<typeof setTimeout>>();
  function evict(cwd: string) {
    clearTimeout(expirations.get(cwd));
    expirations.delete(cwd);
    cache.delete(cwd);
  }
  function remember(cwd: string, snapshot: PathSnapshot) {
    if (cache.get(cwd) === snapshot) return;
    evict(cwd);
    cache.set(cwd, snapshot);
    if (cache.size > maxCachedProjects) evict(cache.keys().next().value!);
    // Idle projects never issue the next query that would otherwise retire the snapshot.
    const ttl = snapshot.paths.length >= largeSnapshotSize ? verifiedHitTtlMs : cacheTtlMs;
    const timer = setTimeout(
      () => {
        if (expirations.get(cwd) === timer) evict(cwd);
      },
      Math.max(0, ttl - (Date.now() - snapshot.updatedAt)),
    );
    timer.unref?.();
    expirations.set(cwd, timer);
  }
  return {
    clear() {
      for (const cwd of cache.keys()) evict(cwd);
    },
    invalidate(cwd: string) {
      evict(cwd);
      const scan = scans.get(cwd);
      if (scan) scan.invalidated = true;
    },
    async suggest(cwd: string, query: string, signal: AbortSignal): Promise<FileIndexResult> {
      if (typeof query !== "string" || query.length > 200) throw new Error("搜索条件无效。");
      signal.throwIfAborted();
      const needle = query
        .trim()
        .replace(/[\\/]+/gu, "/")
        .replace(/^(?:\.\/)+/u, "")
        .toLowerCase();
      if (!needle) return { matches: [], total: 0, indexed: 0, excludedContents: 0, updatedAt: 0 };
      for (;;) {
        signal.throwIfAborted();
        const cached = cache.get(cwd);
        if (cached) {
          const age = Date.now() - cached.updatedAt;
          if (age >= 0 && age < cacheTtlMs) {
            cache.delete(cwd);
            cache.set(cwd, cached);
            return rankPaths(cached, needle);
          }
          if (
            age >= cacheTtlMs &&
            age < verifiedHitTtlMs &&
            cached.paths.length >= largeSnapshotSize
          ) {
            const result = rankPaths(cached, needle);
            if (result.matches.length) {
              const checks = await Promise.allSettled(
                result.matches.map(({ path }) =>
                  inspectProjectPath(cwd, path.split("/"), false, signal),
                ),
              );
              signal.throwIfAborted();
              if (cache.get(cwd) !== cached) continue;
              if (checks.every((check) => check.status === "fulfilled")) return result;
            }
          }
          evict(cwd);
        }
        let scan = scans.get(cwd);
        if (!scan) {
          scan = { owner: signal, done: scanPaths(cwd, signal), invalidated: false, waiters: 0 };
          scans.set(cwd, scan);
        }
        scan.waiters++;
        try {
          const snapshot = await scan.done;
          signal.throwIfAborted();
          if (scan.invalidated || scan.owner.aborted) {
            if (scans.get(cwd) === scan) scans.delete(cwd);
            continue;
          }
          remember(cwd, snapshot);
          return rankPaths(snapshot, needle);
        } catch (error) {
          // A still-open window can replace an aborted scan after it has settled.
          if (signal.aborted || (!scan.owner.aborted && !scan.invalidated)) throw error;
          if (scans.get(cwd) === scan) scans.delete(cwd);
        } finally {
          if (--scan.waiters === 0 && scans.get(cwd) === scan) scans.delete(cwd);
        }
      }
    },
    waitForOwner(signal: AbortSignal) {
      return Promise.allSettled(
        [...scans.values()].filter((scan) => scan.owner === signal).map((scan) => scan.done),
      );
    },
  };
}
