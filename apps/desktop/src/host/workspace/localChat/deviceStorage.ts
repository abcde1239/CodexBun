import { lstat, opendir, realpath } from "node:fs/promises";
import { basename, join, relative, resolve } from "node:path";
import { assertScratchParent, readSavedLocalChat, savedChatDirectory } from "./localScratch.ts";
import { isCodexThreadId } from "../../../shared/conversation/codexThreadId.ts";
import {
  archiveAgeDays,
  type StorageCategory,
  type StorageMeasurement,
} from "../../../shared/settings/deviceStorage.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";

// Measure logical file lengths only. Both budgets are per category, so a large
// sessions tree cannot starve small app-owned directories.
async function measure(
  category: StorageCategory,
  path: string,
  sqlite = false,
  excluded: string[] = [],
): Promise<StorageMeasurement> {
  const archivedRollouts =
    category === "archivedSessions"
      ? archiveAgeDays.map((days) => ({ days, files: 0, bytes: 0 }))
      : undefined;
  const result = {
    category,
    path,
    files: 0,
    bytes: 0,
    partial: false,
    ...(archivedRollouts && { archivedRollouts }),
  };
  const scannedAt = Date.now();
  const deadline = performance.now() + 5000;
  let remaining = 50_000;
  const measured = new Set<string>();
  function exhausted() {
    return remaining <= 0 || performance.now() >= deadline;
  }
  async function visit(current: string, depth: number) {
    if (exhausted() || depth > 64) {
      result.partial = true;
      return;
    }
    remaining--;
    try {
      const stat = await lstat(current);
      if (
        stat.isSymbolicLink() ||
        ((depth === 0 || stat.isDirectory()) && relative(current, await realpath(current)) !== "")
      ) {
        result.partial = true;
        return;
      }
      if (stat.isFile()) {
        result.files++;
        result.bytes += stat.size;
        if (category === "localChats" && depth === 1 && current.endsWith(".json")) {
          const id = basename(current, ".json");
          if (isCodexThreadId(id)) {
            const saved = readSavedLocalChat(path, id);
            if (saved.parent) {
              assertScratchParent(path, saved.parent, excluded);
              const cwd = savedChatDirectory(path, saved);
              const s = await lstat(cwd, { bigint: true });
              if (
                !s.isDirectory() ||
                relative(cwd, await realpath(cwd)) !== "" ||
                saved.identity !== [s.dev, s.ino].join(":")
              )
                throw new Error("本地聊天目录已更改。");
              if (!measured.has(cwd)) {
                measured.add(cwd);
                await visit(cwd, depth + 1);
              }
            }
          }
        }
        if (archivedRollouts && /^rollout-.+\.jsonl$/i.test(basename(current))) {
          for (const bucket of archivedRollouts) {
            if (scannedAt - stat.mtimeMs >= bucket.days * 86_400_000) {
              bucket.files++;
              bucket.bytes += stat.size;
            }
          }
        }
        return;
      }
      if (!stat.isDirectory() || sqlite) {
        result.partial = true;
        return;
      }
      for await (const child of await opendir(current)) {
        if (exhausted()) {
          result.partial = true;
          break;
        }
        await visit(join(current, child.name), depth + 1);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || depth !== 0) result.partial = true;
    }
  }
  await visit(path, 0);
  if (sqlite) for (const suffix of ["-wal", "-shm", "-journal"]) await visit(path + suffix, 0);
  return result;
}

export function measureDeviceStorage(
  userData: string,
  codexHome: string,
  registeredPaths: string[] = [],
) {
  return Promise.all([
    measure("sessions", resolve(codexHome, "sessions")),
    measure("archivedSessions", resolve(codexHome, "archived_sessions")),
    measure("codexWorktrees", resolve(codexHome, "worktrees")),
    ...(relative(resolve(codexHome), resolve(userData))
      ? [measure("managedWorktrees", resolve(userData, "worktrees"))]
      : []),
    measure("worktreeSnapshots", resolve(userData, "worktree-recovery", "snapshots")),
    measure("localChats", resolve(userData, "local-chats"), false, [codexHome, ...registeredPaths]),
    measure("threads", resolve(userData, "threads")),
    measure("usage", resolve(userData, "usage.sqlite"), true),
    measure("pets", resolve(userData, "pets")),
  ]);
}

export function createDeviceStorageReader(
  userData: string,
  codexHome: () => string,
  protectedPaths: () => string[],
  sidebarCachePreview: ThreadStore["sidebarCachePreview"],
) {
  let pending: ReturnType<typeof measureDeviceStorage> | undefined;
  return async () => {
    pending ??= measureDeviceStorage(userData, codexHome(), protectedPaths()).finally(() => {
      pending = undefined;
    });
    const rows = await pending;
    try {
      return { rows, sidebarCache: sidebarCachePreview(), sidebarCacheUnavailable: false };
    } catch {
      return { rows, sidebarCache: null, sidebarCacheUnavailable: true };
    }
  };
}
