import { localChatLease } from "./localChatLease.ts";
import { isCodexThreadId } from "../../../shared/conversation/codexThreadId.ts";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { acquireEnvironmentLock } from "../../platform/storage/fileLease.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import type {
  ChooseProjectlessDirectory,
  ProjectlessDirectory,
} from "../../../shared/workspace/projectlessDirectory.ts";
import { randomUUID } from "node:crypto";
import type { Workspace } from "@shared/workspace/workspace.ts";

function inside(root: string, path: string) {
  const tail = relative(root, path);
  return tail === "" || (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`));
}
export function pathsOverlap(base: string, project: string) {
  return inside(project, base) || inside(base, project);
}

export function indexOverlapsProject(base: string, project: string) {
  return pathsOverlap(base, project) || pathsOverlap(base, physicalLocation(project));
}
type ScratchParent = { path: string; identity: string };
type SavedChat = {
  id: string;
  directory: string;
  title: string;
  identity: string;
  updatedAt: number;
  parent?: ScratchParent;
};

const invalidParent = () => new Error("请选择项目、应用数据和 Codex 配置之外的本机文件夹。");
function validParent(value: ScratchParent | undefined): value is ScratchParent {
  return (
    !!value &&
    typeof value.path === "string" &&
    isAbsolute(value.path) &&
    resolve(value.path) === value.path &&
    value.path.length <= 460 &&
    typeof value.identity === "string" &&
    /^\d+:\d+:-?\d+$/.test(value.identity)
  );
}

// Resolve existing ancestors too: a missing registered path may sit below a junction.
function physicalLocation(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync.native(path);
  const parent = dirname(path);
  return parent === path ? path : join(physicalLocation(parent), basename(path));
}

export function projectlessProtectedPaths(
  store: Pick<ThreadStore, "registeredPaths" | "savedProjectSettings">,
) {
  return store
    .registeredPaths()
    .flatMap((path) => [path, ...(store.savedProjectSettings(path)?.sourceDirectories ?? [])]);
}

function checkParent(base: string, path: string, projects: string[]) {
  if (
    !isAbsolute(path) ||
    resolve(path) !== path ||
    path.length > 460 ||
    (process.platform === "win32" && !/^[A-Za-z]:\\/.test(path)) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path) ||
    dirname(path) === path
  )
    throw invalidParent();
  const excluded = [dirname(base), join(homedir(), ".codex"), ...projects];
  if (process.env.CODEX_HOME) excluded.push(resolve(process.env.CODEX_HOME));
  if (excluded.some((p) => indexOverlapsProject(path, p))) throw invalidParent();
  for (let dir = path; ; dir = dirname(dir)) {
    if (
      /^\.git$/i.test(basename(dir)) ||
      existsSync(join(dir, ".git")) ||
      (existsSync(join(dir, "HEAD")) && existsSync(join(dir, "objects")))
    )
      throw invalidParent();
    if (dirname(dir) === dir) break;
  }
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || !stat.ino || realpathSync.native(path) !== path) throw invalidParent();
  return { path, identity: [stat.dev, stat.ino, stat.birthtimeNs].join(":") };
}

export function assertScratchParent(
  base: string,
  parent: ScratchParent | undefined,
  projects: string[],
) {
  if (parent && checkParent(base, parent.path, projects).identity !== parent.identity)
    throw new Error("本地聊天目录已更改。");
}

function readPreference(base: string): { revision: string; parent?: ScratchParent } {
  const path = base + ".directory.json";
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { revision: "default" };
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || realpathSync.native(path) !== path)
    throw invalidParent();
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (
    !value ||
    typeof value.revision !== "string" ||
    (value.parent !== undefined && !validParent(value.parent))
  )
    throw invalidParent();
  return value;
}

// Live drafts have no thread id or index row until the engine accepts the first turn.
const draftParents = new Map<string, Set<ScratchParent>>();
function* registeredParents(base: string) {
  yield* draftParents.get(base) ?? [];
  if (!existsSync(base)) return;
  if (realpathSync.native(base) !== base) throw invalidParent();
  for (const file of readdirSync(base)) {
    if (!file.endsWith(".json") || !isCodexThreadId(file.slice(0, -5))) continue;
    const { parent } = readSavedLocalChat(base, file.slice(0, -5));
    if (parent) yield parent;
  }
}

// Used by project selection, source-directory actions and Codex project exchange.
export function overlapsScratch(base: string, project: string) {
  if (pathsOverlap(base, project)) return true;
  const selected = readPreference(base).parent;
  if (selected && pathsOverlap(selected.path, project)) return true;
  for (const parent of registeredParents(base)) if (pathsOverlap(parent.path, project)) return true;
  return false;
}

export function createProjectlessDirectoryStore(
  base: string,
  projects: () => string[],
  pick: () => Promise<string[]>,
) {
  function read(): ProjectlessDirectory {
    const { parent, revision } = readPreference(base);
    return { path: parent?.path ?? base, mode: parent ? "custom" : "default", revision };
  }
  async function choose(request: ChooseProjectlessDirectory): Promise<ProjectlessDirectory> {
    if (
      !request ||
      !["custom", "default"].includes(request.mode) ||
      typeof request.revision !== "string" ||
      Object.keys(request).some((key) => key !== "mode" && key !== "revision")
    )
      throw invalidParent();
    const assertCurrent = () => {
      if (read().revision !== request.revision)
        throw new Error("项目外聊天文件夹已更改，请重新读取。");
    };
    assertCurrent();
    const paths = request.mode === "custom" ? await pick() : [];
    if (request.mode === "custom" && !paths.length) return read();
    if (paths.length > 1) throw invalidParent();
    const file = base + ".directory.json";
    if (realpathSync.native(dirname(base)) !== dirname(base)) throw invalidParent();
    const release = await acquireEnvironmentLock(file + ".lock");
    const temporary = file + "." + randomUUID() + ".tmp";
    try {
      assertCurrent();
      const parent = paths.length ? checkParent(base, paths[0]!, projects()) : undefined;
      if (parent)
        for (const prior of registeredParents(base)) {
          if (pathsOverlap(parent.path, prior.path) && parent.path !== prior.path)
            throw invalidParent();
        }
      writeFileSync(temporary, JSON.stringify({ revision: randomUUID(), parent }), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temporary, file);
      return read();
    } finally {
      try {
        if (existsSync(temporary)) unlinkSync(temporary);
      } finally {
        await release();
      }
    }
  }
  return { read, choose };
}

export function readSavedLocalChat(base: string, id: string): SavedChat {
  if (!isCodexThreadId(id)) throw new Error("无效的会话标识。");
  const file = join(base, id + ".json");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync.native(file) !== file || stat.size > 4096)
    throw new Error("本地会话索引无效。");
  const value = JSON.parse(readFileSync(file, "utf8"));
  if (
    value.id !== id ||
    typeof value.directory !== "string" ||
    !/^chat-[a-z0-9]{6}$/i.test(value.directory) ||
    typeof value.identity !== "string" ||
    (value.parent !== undefined && !validParent(value.parent)) ||
    typeof value.title !== "string" ||
    !Number.isFinite(value.updatedAt)
  )
    throw new Error("本地会话索引无效。");
  return value;
}

export function savedChatDirectory(base: string, saved: SavedChat) {
  return join(saved.parent?.path ?? base, saved.directory);
}

export function readSearchableLocalChat(base: string, projects: string[], id: string) {
  if (
    realpathSync.native(base) !== base ||
    projects.some((path) => indexOverlapsProject(base, path))
  )
    return;
  const saved = readSavedLocalChat(base, id);
  if (existsSync(join(base, id + ".archived"))) return;
  if (saved.parent) assertScratchParent(base, saved.parent, projects);
  const cwd = savedChatDirectory(base, saved);
  const stat = lstatSync(cwd, { bigint: true });
  if (
    stat.isDirectory() &&
    realpathSync.native(cwd) === cwd &&
    saved.identity === String(stat.dev) + ":" + stat.ino
  )
    return { cwd, title: saved.title };
}

export function localChatTitle(base: string, threadId: string) {
  return readSavedLocalChat(base, threadId).title;
}

export function setLocalChatArchived(base: string, id: string, archived: boolean) {
  readSavedLocalChat(base, id);
  const marker = join(base, id + ".archived");
  const release = localChatLease(base, id, "mutation");
  try {
    if (archived) writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
    else unlinkSync(marker);
  } finally {
    release();
  }
}

export function listLocalChats(base: string, archived = false) {
  return readdirSync(base)
    .filter((name) => name.endsWith(".json"))
    .flatMap((name) => {
      try {
        const { id, title, updatedAt } = readSavedLocalChat(base, name.slice(0, -5));
        return existsSync(join(base, id + ".archived")) === archived
          ? [{ id, title, updatedAt }]
          : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function allocateScratch(base: string, projects: () => string[], threadId?: string) {
  function assertBase() {
    const parent = dirname(base);
    if (
      !isAbsolute(base) ||
      projects().some((path) => indexOverlapsProject(base, path)) ||
      (existsSync(parent)
        ? realpathSync.native(parent) !== parent
        : realpathSync.native(dirname(parent)) !== dirname(parent))
    )
      throw new Error("无法隔离本地聊天目录。");
  }
  assertBase();
  mkdirSync(base, { recursive: true, mode: 0o700 });
  if (realpathSync.native(base) !== base) throw new Error("本地聊天目录已更改。");
  let saved = threadId ? readSavedLocalChat(base, threadId) : undefined;
  if (saved && existsSync(join(base, saved.id + ".archived")))
    throw new Error("此会话已归档，请先恢复。");
  const parent = saved ? saved.parent : readPreference(base).parent;
  function assertParent() {
    if (parent) assertScratchParent(base, parent, projects());
  }
  assertParent();
  const cwd = saved
    ? savedChatDirectory(base, saved)
    : mkdtempSync(join(parent?.path ?? base, "chat-"));
  const identity = lstatSync(cwd, { bigint: true });
  function intact() {
    const now = lstatSync(cwd, { bigint: true });
    return (
      now.isDirectory() &&
      realpathSync.native(cwd) === cwd &&
      now.dev === identity.dev &&
      now.ino === identity.ino
    );
  }
  if (!intact() || (saved && saved.identity !== String(identity.dev) + ":" + identity.ino))
    throw new Error("本地聊天目录已更改。");
  const workspace: Workspace = {
    kind: "projectless",
    name: "不在项目中工作",
    path: `local-chat:${randomUUID()}`,
  };
  let release = saved ? localChatLease(base, saved.id, "activity") : undefined;
  if (saved && existsSync(join(base, saved.id + ".archived"))) {
    release?.();
    throw new Error("此会话已归档，请先恢复。");
  }
  if (!saved && parent) {
    const parents = draftParents.get(base) ?? new Set<ScratchParent>();
    parents.add(parent);
    draftParents.set(base, parents);
  }
  function releaseDraft() {
    if (parent) {
      const parents = draftParents.get(base);
      parents?.delete(parent);
      if (!parents?.size) draftParents.delete(base);
    }
  }
  return {
    workspace,
    get threadId() {
      return saved?.id;
    },
    bind(id: string, text: string) {
      if (saved) {
        if (saved.id !== id) throw new Error("本地会话已更改。");
        return;
      }
      assertBase();
      assertParent();
      if (!isCodexThreadId(id) || !intact()) throw new Error("无效的本地会话。");
      const row = {
        id,
        directory: basename(cwd),
        ...(parent && { parent }),
        title: text.trim().slice(0, 80) || "本地聊天",
        identity: String(identity.dev) + ":" + identity.ino,
        updatedAt: Date.now(),
      };
      const temporary = join(base, randomUUID() + ".tmp");
      release = localChatLease(base, id, "activity");
      try {
        writeFileSync(temporary, JSON.stringify(row), { flag: "wx", mode: 0o600 });
        linkSync(temporary, join(base, id + ".json"));
      } catch (error) {
        release();
        release = undefined;
        throw error;
      } finally {
        if (existsSync(temporary)) unlinkSync(temporary);
      }
      saved = row;
      releaseDraft();
    },
    cwd() {
      assertBase();
      assertParent();
      if (!intact()) throw new Error("本地聊天目录已更改。");
      return cwd;
    },
    dispose() {
      release?.();
      release = undefined;
      releaseDraft();
      // Never follow a replacement, or recursively delete files left by another writer.
      try {
        if (!saved && intact()) {
          assertBase();
          assertParent();
          rmdirSync(cwd);
        }
      } catch {
        /* Nonempty or replaced directories are left untouched. */
      }
    },
  };
}
