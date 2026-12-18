import { localChatLease } from "./localChatLease.ts";
import { randomUUID } from "node:crypto";
import {
  type BigIntStats,
  linkSync,
  lstatSync,
  mkdtempSync,
  opendirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  archiveAgeDays,
  type ArchiveAge,
  type ArchivedStorageFile,
  type ArchivedStorageRequest,
  type ArchivedStorageResult,
} from "../../../shared/settings/deviceStorage.ts";
import { isCodexThreadId } from "../../../shared/conversation/codexThreadId.ts";
import { isProjectFileLabel } from "../../platform/files/projectFiles.ts";
import {
  assertScratchParent,
  pathsOverlap,
  readSavedLocalChat,
  savedChatDirectory,
} from "./localScratch.ts";
import { openWindowsArchiveFiles } from "../../platform/windows/archivedStorageFiles.ts";

type Context = {
  userData: string;
  codexHome: () => string;
  registeredPaths: () => string[];
  idle: (threadId: string) => boolean;
};

const changed = () => new Error("归档、文件或目录已经变化，请重新预览。");
const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
const identity = (s: BigIntStats) => [s.dev, s.ino, s.birthtimeNs].join(":");
const version = (s: BigIntStats) => [identity(s), s.size, s.ctimeNs, s.mtimeNs].join(":");

// Also resolve aliases in an existing ancestor of a currently missing configured home.
function physicalLocation(path: string): string {
  if (!isAbsolute(path)) throw changed();
  if (stat(path)) return realpathSync.native(path);
  const parent = dirname(path);
  if (parent === path) throw changed();
  return resolve(physicalLocation(parent), relative(parent, path));
}

function* children(path: string) {
  const dir = opendirSync(path);
  try {
    for (let child = dir.readSync(); child; child = dir.readSync()) yield child;
  } finally {
    dir.closeSync();
  }
}

type Candidate = { row: ArchivedStorageFile; id: string; stamp: string };
type Approval = {
  version: string;
  days: ArchiveAge;
  expires: number;
  files: Map<string, Candidate>;
};

export function createArchivedStorageCleanup(context: Context) {
  const base = join(context.userData, "local-chats");
  let approval: Approval | undefined;
  let windows: Awaited<ReturnType<typeof openWindowsArchiveFiles>> | undefined;
  function physical(path: string, directory: boolean) {
    windows?.physical(path);
    const s = stat(path);
    if (
      !s ||
      !s.ino ||
      (directory ? !s.isDirectory() : !s.isFile() || s.nlink !== 1n) ||
      relative(path, realpathSync.native(path)) !== ""
    )
      throw changed();
    return s;
  }

  function boundary() {
    const excluded = [context.codexHome(), join(homedir(), ".codex"), ...context.registeredPaths()];
    if (
      excluded.some(
        (path) => pathsOverlap(base, resolve(path)) || pathsOverlap(base, physicalLocation(path)),
      )
    )
      throw changed();
    for (let dir = base; ; dir = dirname(dir)) {
      physical(dir, true);
      if (stat(join(dir, ".git"))) throw changed();
      if (dirname(dir) === dir) break;
    }
  }

  // Refuse ambiguous ownership, even if the second registration is not archived.
  function registrations() {
    const owners = new Map<string, string | null>();
    let count = 0;
    for (const entry of children(base)) {
      if (++count > 20000) throw new Error("本地会话登记超过可核对的上限。");
      const id = entry.name.slice(0, -5);
      if (!entry.name.endsWith(".json") || !isCodexThreadId(id)) continue;
      physical(join(base, entry.name), false);
      const key = savedChatDirectory(base, readSavedLocalChat(base, id)).toLowerCase();
      owners.set(key, owners.has(key) ? null : id);
    }
    return owners;
  }

  function archived(id: string, cutoff: number, owners: Map<string, string | null>) {
    const marker = join(base, id + ".archived");
    const index = join(base, id + ".json");
    if (!stat(marker) || !context.idle(id)) return;
    const archivedStat = physical(marker, false);
    const indexStat = physical(index, false);
    const saved = readSavedLocalChat(base, id);
    const root = savedChatDirectory(base, saved);
    if (
      owners.get(root.toLowerCase()) !== id ||
      archivedStat.size !== 0n ||
      saved.updatedAt > cutoff ||
      Number(archivedStat.mtimeMs) > cutoff
    )
      return;
    if (saved.parent) {
      assertScratchParent(base, saved.parent, [...context.registeredPaths(), context.codexHome()]);
      for (let dir = saved.parent.path; ; dir = dirname(dir)) {
        physical(dir, true);
        if (dirname(dir) === dir) break;
      }
    }
    const rootStat = physical(root, true);
    if (saved.identity !== [rootStat.dev, rootStat.ino].join(":")) throw changed();
    return {
      root,
      saved,
      rootStat,
      marker,
      index,
      stamp: [version(archivedStat), version(indexStat), identity(rootStat)].join("/"),
    };
  }

  type Archive = NonNullable<ReturnType<typeof archived>>;
  function inspectPath(chat: Archive, name: string, directory: boolean) {
    const parts = name.split("/");
    let path = chat.root;
    let currentStat = chat.rootStat;
    let stamp = chat.stamp;
    for (const [index, part] of parts.entries()) {
      if (stat(join(path, ".git")) || (stat(join(path, "HEAD")) && stat(join(path, "objects"))))
        throw changed();
      path = join(path, part);
      const isDir = directory || index < parts.length - 1;
      const s = physical(path, isDir);
      if (s.dev !== chat.rootStat.dev) throw changed();
      stamp += "/" + (isDir ? identity(s) : version(s));
      currentStat = s;
    }
    return { path, stat: currentStat, stamp };
  }

  function preview(days: ArchiveAge): ArchivedStorageResult {
    approval = undefined;
    if (!archiveAgeDays.includes(days)) throw changed();
    const files = new Map<string, Candidate>();
    const cutoff = Date.now() - days * 86400000;
    let partial = false,
      scanned = 0;
    const deadline = performance.now() + 4000;
    function exhausted() {
      return files.size >= 500 || scanned >= 10000 || performance.now() >= deadline;
    }
    function visit(chat: Archive, prefix: string) {
      const path = prefix ? inspectPath(chat, prefix, true).path : chat.root;
      if (stat(join(path, ".git")) || (stat(join(path, "HEAD")) && stat(join(path, "objects"))))
        return;
      for (const entry of children(path)) {
        if (exhausted()) {
          partial = true;
          break;
        }
        scanned++;
        const name = prefix ? prefix + "/" + entry.name : entry.name;
        if (entry.name.startsWith(".") || !isProjectFileLabel(name)) continue;
        try {
          if (entry.isDirectory()) visit(chat, name);
          else if (entry.isFile()) {
            const info = inspectPath(chat, name, false);
            const s = info.stat;
            if (Number(s.mtimeMs) > cutoff || !s.size || s.size > BigInt(Number.MAX_SAFE_INTEGER))
              continue;
            const row = {
              key: randomUUID(),
              directory: chat.saved.directory,
              title: chat.saved.title,
              name,
              bytes: Number(s.size),
            };
            files.set(row.key, { row, id: chat.saved.id, stamp: info.stamp });
          }
        } catch {
          partial = true;
        }
      }
    }
    if (stat(base)) {
      boundary();
      const owners = registrations();
      for (const id of owners.values()) {
        if (exhausted()) {
          partial = true;
          break;
        }
        if (!id) continue;
        try {
          const chat = archived(id, cutoff, owners);
          if (chat) {
            const release = localChatLease(base, id, "inspect");
            try {
              visit(chat, "");
            } finally {
              release();
            }
          }
        } catch {
          partial = true;
        }
      }
    }
    approval = { version: randomUUID(), expires: Date.now() + 5 * 60000, days, files };
    return {
      status: "preview",
      version: approval.version,
      files: [...files.values()].map((f) => f.row),
      partial,
    };
  }

  function dispose(
    request: Extract<ArchivedStorageRequest, { action: "dispose" }>,
  ): ArchivedStorageResult {
    const approved = approval;
    approval = undefined; // A replay cannot authorize a second mutation.
    if (
      !approved ||
      request.version !== approved.version ||
      Date.now() > approved.expires ||
      !Array.isArray(request.keys) ||
      !request.keys.length ||
      request.keys.length > approved.files.size ||
      new Set(request.keys).size !== request.keys.length
    )
      return { status: "changed" };
    const approvedFiles = approved.files;
    const cutoff = Date.now() - approved.days * 86400000;
    function verify(key: string, owners: Map<string, string | null>) {
      const file = approvedFiles.get(key);
      if (!file) throw changed();
      const chat = archived(file.id, cutoff, owners);
      if (!chat || chat.saved.directory !== file.row.directory) throw changed();
      const info = inspectPath(chat, file.row.name, false);
      if (file.stamp !== info.stamp) throw changed();
      return { ...info, file, root: chat.root, index: chat.index, marker: chat.marker };
    }
    const result: Extract<ArchivedStorageResult, { status: "disposed" }> = {
      status: "disposed",
      deleted: 0,
      bytes: 0,
      failed: [],
      retained: [],
    };
    // Claim a single directory entry on the same volume before unlink. Only an
    // identity-checked file at our fresh private name can be unlinked.
    const releases: (() => void)[] = [];
    const staging = new Map<string, string>();
    try {
      boundary();
      const owners = registrations();
      const ids = new Set(request.keys.map((key) => approved.files.get(key)?.id));
      for (const id of ids) {
        if (!id) throw changed();
        releases.push(localChatLease(base, id, "mutation"));
      }
      for (const key of request.keys) verify(key, owners); // Reject a stale selection before removing its first file.
      for (const key of request.keys) {
        const row = approved.files.get(key)!.row;
        let held = "";
        let original: string | undefined;
        try {
          const info = verify(key, owners);
          if (windows) {
            windows.remove(info.path, info.index, info.marker, () => verify(key, owners));
            result.deleted++;
            result.bytes += row.bytes;
            continue;
          }
          const before = physical(info.path, false);
          if (!info.stamp.endsWith("/" + version(before))) throw changed();
          // Keep claims outside the engine's writable cwd, on the source volume.
          const stageParent = before.dev === physical(base, true).dev ? base : dirname(info.root);
          let stage = staging.get(stageParent);
          if (!stage) {
            stage = mkdtempSync(join(stageParent, ".cleanup-"));
            staging.set(stageParent, stage);
          }
          held = join(stage, randomUUID());
          renameSync(info.path, held);
          original = info.path;
          const claimed = physical(held, false);
          if (
            identity(before) !== identity(claimed) ||
            before.size !== claimed.size ||
            before.mtimeNs !== claimed.mtimeNs
          )
            throw changed();
          unlinkSync(held);
          result.deleted++;
          result.bytes += row.bytes;
        } catch {
          result.failed.push(row.directory + "/" + row.name);
          if (original) {
            // A competing writer may already have occupied the original name.
            // Hard-link restoration is no-replace. Keep the claim if restoration fails.
            try {
              physical(dirname(original), true);
              physical(held, false);
              linkSync(held, original);
              unlinkSync(held);
            } catch {
              result.retained.push(held);
            }
          }
        }
      }
    } catch {
      if (!staging.size) return { status: "changed" };
      throw changed();
    } finally {
      for (const release of releases) release();
      for (const stage of staging.values()) {
        try {
          rmdirSync(stage);
        } catch {
          /* Retain unresolved files. */
        }
      }
    }
    return result;
  }

  return async (request: ArchivedStorageRequest): Promise<ArchivedStorageResult> => {
    if (process.platform === "win32" && typeof Bun !== "undefined")
      windows = await openWindowsArchiveFiles();
    try {
      if (request?.action === "inspect") return preview(request.days);
      if (request?.action === "dispose") return dispose(request);
      throw changed();
    } finally {
      windows?.close();
      windows = undefined;
    }
  };
}
