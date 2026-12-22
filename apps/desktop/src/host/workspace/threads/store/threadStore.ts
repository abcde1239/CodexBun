import type { DesktopToolRequest } from "../../../platform/toolContract.ts";
import { createPluginGrantStore } from "./pluginGrants.ts";
import { createComputerTaskGrantStore } from "./computerTaskGrants.ts";
import { managedBudgetStore } from "./managedBudgetStore.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  unlinkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import type {
  CodexProjectLink,
  ThreadAction,
  UpdateProjectSourceDirectoriesRequest,
  WorkspaceThreads,
} from "../../../../shared/workspace/workspace.ts";
import {
  applyThreadAction,
  isArchived,
  isId,
  isRecord,
  readCatalog,
  shortTitle,
  type Thread,
  type ThreadCatalog,
} from "./catalog.ts";
import { captureSidebarSnapshot, previewFromCatalog, readSidebarIds } from "./sidebarSnapshot.ts";

// A reserved non-thread ID keeps uncertain forks in the existing migration ledger.
// Older readers also refuse it as a fork target rather than issuing another fork.
const unconfirmedMigrationFork = "unconfirmed-migration-fork";
const maxUnconfirmedMigrationForks = 64;

export class MigrationForkBlocked extends Error {
  readonly reason: "unconfirmed" | "capacity";

  constructor(reason: "unconfirmed" | "capacity") {
    super(`Migration fork blocked: ${reason}`);
    this.reason = reason;
  }
}

type Selection = { revision: string | null; id: string | null; discovered?: true };
type SavedProject = {
  reviewEnabled?: boolean;
  navigationEnabled?: boolean;
  codexLink?: CodexProjectLink;
  path: string;
  selection?: Selection;
  archived?: true;
  removed?: true;
  name?: string;
  sourceDirectories?: string[];
};
type Registry = { path: string | null; projects: SavedProject[] };

function projectKey(path: string) {
  return createHash("sha256").update(path).digest("hex");
}

function accessible(path: string) {
  try {
    if (key(path) !== path || !statSync(path).isDirectory()) return false;
    accessSync(path, constants.R_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function key(path: string) {
  if (!isAbsolute(path)) throw new Error("Expected an absolute workspace path");
  return realpathSync.native(path);
}

function directoryIdentity(path: string) {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

function validProjectName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Array.from(value).every((character) => character >= " " && character !== "\u007f")
  );
}

export function canonicalProjectSourceDirectory(path: unknown) {
  try {
    if (typeof path === "string") {
      const canonical = key(path);
      if (accessible(canonical)) return canonical;
    }
  } catch {
    // Report missing paths, non-directories and malformed input consistently.
  }
  throw new Error("来源目录不存在或无法访问。");
}

export function createThreadStore(root: string) {
  const last = join(root, "last-workspace.json");
  const sidebar = join(root, "last-sidebar-threads.json");
  function fileFor(project: string) {
    return join(root, projectKey(project) + ".json");
  }
  function write(file: string, value: object) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const temp = join(root, randomUUID() + ".tmp");
    try {
      writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
  function acquireCatalogLock(file: string) {
    const lock = `${file}.lock`;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    try {
      mkdirSync(lock);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new Error(
        `Workspace catalog is busy. Retry; if it persists, stop all CodexBun hosts before removing the empty lock directory: ${lock}`,
      );
    }
    return () => rmdirSync(lock);
  }
  function withLock<T>(file: string, operation: () => T): T {
    const release = acquireCatalogLock(file);
    try {
      return operation();
    } finally {
      release();
    }
  }
  function registry(): Registry {
    let data: unknown;
    try {
      data = readJson(last);
    } catch (error) {
      if (error instanceof SyntaxError)
        throw new Error("Invalid saved project registry", { cause: error });
      throw error;
    }
    if (data === undefined) return { path: null, projects: [] };
    if (!isRecord(data)) throw new Error("Invalid saved project registry");
    if (!("projects" in data)) {
      // Only a well-formed old picker hint is accepted, never a discovered catalog.
      if (typeof data.path !== "string" || !isAbsolute(data.path))
        throw new Error("Invalid saved project registry");
      const path = accessible(data.path) ? data.path : null;
      return { path, projects: path ? [{ path }] : [] };
    }
    if (!Array.isArray(data.projects)) throw new Error("Invalid saved project registry");
    const projects: SavedProject[] = data.projects.map((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.path !== "string" || !isAbsolute(entry.path))
        throw new Error("Invalid saved project");
      if (entry.archived !== undefined && entry.archived !== true)
        throw new Error("Invalid saved project archive state");
      if (entry.removed !== undefined && entry.removed !== true)
        throw new Error("Invalid saved project removal state");
      const saved: SavedProject = {
        path: entry.path,
        ...(entry.archived === true && { archived: true }),
        ...(entry.removed === true && { removed: true }),
      };
      if (entry.name !== undefined) {
        if (!validProjectName(entry.name)) throw new Error("Invalid saved project name");
        saved.name = entry.name;
      }
      for (const setting of ["reviewEnabled", "navigationEnabled"] as const) {
        if (entry[setting] === undefined) continue;
        if (typeof entry[setting] !== "boolean") throw new Error("Invalid project review setting");
        saved[setting] = entry[setting];
      }
      if (entry.sourceDirectories !== undefined) {
        if (
          !Array.isArray(entry.sourceDirectories) ||
          !entry.sourceDirectories.every((path) => typeof path === "string" && isAbsolute(path))
        )
          throw new Error("Invalid saved project source directories");
        saved.sourceDirectories = entry.sourceDirectories;
      }
      if (entry.codexLink !== undefined) {
        const link = entry.codexLink;
        if (!isRecord(link) || !isId(link.projectId) || typeof link.shareThreads !== "boolean")
          throw new Error("Invalid Codex project link");
        saved.codexLink = { projectId: link.projectId, shareThreads: link.shareThreads };
      }
      const selection = entry.selection;
      if (selection === undefined) return saved;
      if (
        !isRecord(selection) ||
        (selection.id !== null && !isId(selection.id)) ||
        (selection.discovered !== undefined &&
          (selection.discovered !== true || !isId(selection.id))) ||
        !(selection.revision === null || isId(selection.revision))
      )
        throw new Error("Invalid saved project selection");
      return {
        ...saved,
        selection: {
          id: selection.id,
          revision: selection.revision,
          ...(selection.discovered === true ? { discovered: true as const } : {}),
        },
      };
    });
    if (
      (data.path !== null &&
        (typeof data.path !== "string" || !projects.some((p) => p.path === data.path))) ||
      new Set(projects.map((p) => p.path)).size !== projects.length
    )
      throw new Error("Invalid saved project registry");
    return { path: data.path, projects };
  }
  function registered(state: Registry, path: string) {
    const project = state.projects.find((p) => p.path === path);
    if (!project) throw new Error("Unknown saved project");
    if (project.removed) throw new Error("该项目已移除，请通过文件夹选择器重新打开。");
    if (!accessible(path)) throw new Error("Saved project directory is inaccessible");
    return project;
  }
  function assertProjectOpenable(project: SavedProject) {
    if (project.archived) throw new Error("该项目已归档，请通过文件夹选择器重新打开。");
  }
  function snapshot(path: string, selection?: Selection) {
    const data = readJson(fileFor(path));
    const catalog = readCatalog(data, path);
    const storedActiveThreadId = catalog.activeThreadId;
    const revision = isRecord(data) && isId(data.revision) ? data.revision : null;
    // A direct route changes both project and thread in one registry rename. A later
    // catalog mutation supersedes this selection by writing a fresh revision.
    if (selection && selection.revision === revision) {
      if (
        selection.id !== null &&
        !selection.discovered &&
        !catalog.threads.some((t) => t.id === selection.id)
      )
        throw new Error("Unknown saved thread");
      catalog.activeThreadId = selection.id;
    }
    if (catalog.activeThreadId !== null && isArchived(catalog, catalog.activeThreadId))
      throw new Error("Invalid archived workspace thread selection");
    return { catalog, revision, storedActiveThreadId };
  }
  function mutate(path: string, change: (catalog: ThreadCatalog) => void) {
    const project = key(path);
    const file = fileFor(project);
    withLock(file, () => {
      const { catalog } = snapshot(
        project,
        registry().projects.find((p) => p.path === project)?.selection,
      );
      change(catalog);
      write(file, { path: project, ...catalog, revision: randomUUID() });
    });
  }
  function list(path: string) {
    const project = key(path);
    return snapshot(project, registry().projects.find((p) => p.path === project)?.selection)
      .catalog;
  }
  function savedProjectCatalog() {
    const projects = registry().projects.filter((project) => !project.archived && !project.removed);
    return {
      registeredCount: projects.length,
      projects: projects.filter(({ path }) => accessible(path)),
    };
  }
  function projectCatalog() {
    const { registeredCount, projects } = savedProjectCatalog();
    return {
      registeredCount,
      paths: projects.map((project) => project.path),
    };
  }
  function saveSidebarSnapshot(path: string): void {
    // Recheck the committed project under its registry lock; a stale window
    // must not be able to replace another project's close-time snapshot.
    withLock(last, () => {
      const state = registry();
      if (state.path !== path) return;
      const project = registered(state, path);
      withLock(fileFor(path), () => {
        const { catalog } = snapshot(path, project.selection);
        const saved = captureSidebarSnapshot(projectKey(path), catalog);
        if (saved) write(sidebar, saved);
      });
    });
  }

  function sidebarCachePreview() {
    const stat = lstatSync(sidebar, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || relative(sidebar, realpathSync.native(sidebar)) !== "") return null;
    return {
      bytes: Number(stat.size),
      version: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"),
    };
  }
  function clearSidebarCache(version: string) {
    // The writer takes this lock before replacing the startup snapshot.
    if (!version || !sidebarCachePreview()) return false;
    return withLock(last, () => {
      if (sidebarCachePreview()?.version !== version) return false;
      unlinkSync(sidebar);
      return true;
    });
  }
  function readSidebarSnapshot(path: string): WorkspaceThreads | null {
    try {
      const state = registry();
      if (state.path !== path) return null;
      const project = registered(state, path);
      const ids = readSidebarIds(sidebar, projectKey(path));
      if (!ids?.length) return null;
      const { catalog } = snapshot(path, project.selection);
      return previewFromCatalog(catalog, ids);
    } catch {
      // A corrupt or missing snapshot must not prevent a fresh live list.
      return null;
    }
  }
  // The picker can wait for scoped discovery to drain after the user selects a folder.
  // Pin its canonical directory identity now; only the commit may edit the registry.
  function prepareSelection(path: string, threadId?: null) {
    const project = key(path);
    function identity() {
      if (!accessible(project)) throw new Error("Expected an accessible workspace directory");
      const { dev, ino, birthtimeNs } = statSync(project, { bigint: true });
      return `${dev}:${ino}:${birthtimeNs}`;
    }
    const initialIdentity = identity();
    return {
      path: project,
      commit() {
        withLock(last, () => {
          if (identity() !== initialIdentity) throw new Error("Workspace directory has changed");
          const state = registry();
          let saved = state.projects.find((entry) => entry.path === project);
          if (!saved) {
            saved = { path: project };
            state.projects.push(saved);
          }
          const restoring = saved.archived === true || saved.removed === true;
          delete saved.archived;
          delete saved.removed;
          const next = { ...state, path: project };
          // Recovery restores the saved route even through the picker's blank-chat entry.
          if (restoring || threadId === undefined) {
            write(last, next);
          } else {
            // Enroll/select the picker result and set its blank route in one registry rename.
            const target = saved;
            withLock(fileFor(project), () => {
              const { revision } = snapshot(project, target.selection);
              target.selection = { id: null, revision };
              write(last, next);
            });
          }
        });
        return project;
      },
    };
  }

  return {
    managedBudgets: managedBudgetStore(root),
    computerTaskGrants: createComputerTaskGrantStore(root, { readJson, write, withLock }),
    ...createPluginGrantStore(root, {
      hash: projectKey,
      readJson,
      write,
      withLock,
    }),
    // Claim only after route, policy and interrupted-history checks. This is a
    // negative capability: its presence can refuse a dispatch, never authorize one.
    claimContinuation(threadId: string, turnId: string): void {
      if (!isId(threadId) || !isId(turnId)) throw new Error("继续请求缺少会话或回合标识。");
      const file = join(root, `continued-${projectKey(JSON.stringify([threadId, turnId]))}`);
      try {
        mkdirSync(root, { recursive: true, mode: 0o700 });
        // Exclusive creation arbitrates independent windows/processes. Never roll
        // this back on timeout, disconnect, or crash: the engine may have accepted.
        writeFileSync(file, "", { flag: "wx", mode: 0o600, flush: true });
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EEXIST")
          throw new Error("已尝试继续此回合。请先检查执行结果，再发送新的指令。");
        throw new Error("无法记录本次继续请求，未发送。", { cause });
      }
    },
    lastWorkspace(): string | null {
      try {
        const { path, projects } = registry();
        // An older host could commit a saved route after the project was archived.
        const project = projects.find((entry) => entry.path === path);
        if (project?.archived || project?.removed) return null;
        return path && accessible(path) ? path : null;
      } catch {
        // The registry RPC reports the error. A bad registry must not prevent
        // the desktop from opening or be presented as a valid empty catalog.
        return null;
      }
    },
    projectCatalog,
    savedProjectCatalog,
    savedThreadDirectory() {
      // A single synchronous, validated registry snapshot for the entire tray/search read.
      return savedProjectCatalog().projects.map((project) => ({
        project,
        catalog: snapshot(project.path, project.selection).catalog,
      }));
    },
    savedProjectSettings(path: string) {
      return registry().projects.find((project) => project.path === path);
    },
    getProjectReviewSettings(path: string) {
      const project = registered(registry(), path);
      assertProjectOpenable(project);
      return {
        workspacePath: path,
        reviewEnabled: project.reviewEnabled ?? true,
        navigationEnabled: project.navigationEnabled ?? true,
      };
    },
    setProjectReviewSetting({
      workspacePath,
      setting,
      enabled,
    }: import("@shared/workspace/projectReview.ts").ReviewSettingChange) {
      if (
        (setting !== "reviewEnabled" && setting !== "navigationEnabled") ||
        typeof enabled !== "boolean"
      )
        throw new Error("项目审查设置无效。");
      return withLock(last, () => {
        const state = registry();
        const project = registered(state, workspacePath);
        assertProjectOpenable(project);
        project[setting] = enabled;
        write(last, state);
        return {
          workspacePath,
          reviewEnabled: project.reviewEnabled ?? true,
          navigationEnabled: project.navigationEnabled ?? true,
        };
      });
    },
    assertSourceProject(path: string) {
      assertProjectOpenable(registered(registry(), path));
    },
    updateProjectSourceDirectories(
      this: void,
      request: UpdateProjectSourceDirectoriesRequest,
      assertSourceDirectory: (directory: string, alreadySaved: boolean) => void,
    ) {
      const { workspacePath: path, sourceDirectories: requested, name, expected } = request;
      if (!Array.isArray(requested)) throw new Error("来源目录列表无效。");
      if (name !== undefined && (!validProjectName(name) || !expected))
        throw new Error("项目名称或编辑版本无效。");
      return withLock(last, () => {
        const state = registry();
        const project = registered(state, path);
        assertProjectOpenable(project);
        if (expected !== undefined) {
          const prior = project.sourceDirectories ?? [];
          if (
            expected?.name !== (project.name ?? (basename(path) || path)) ||
            !Array.isArray(expected.sourceDirectories) ||
            expected.sourceDirectories.length !== prior.length ||
            prior.some((entry, index) => expected.sourceDirectories[index] !== entry)
          )
            throw new Error("项目设置已更改，请重新打开编辑项目后再保存。");
        }
        const seen = new Set([directoryIdentity(path)]);
        const directories = Array.from(requested, (entry) => {
          const directory = canonicalProjectSourceDirectory(entry);
          const identity = directoryIdentity(directory);
          if (seen.has(identity)) throw new Error("来源目录与主目录或其他来源目录重复。");
          assertSourceDirectory(directory, project.sourceDirectories?.includes(directory) ?? false);
          seen.add(identity);
          return directory;
        });
        project.sourceDirectories = directories;
        if (name !== undefined) project.name = name.trim();
        write(last, state);
        return project;
      });
    },
    resolveProjectSourceDirectory(path: string, source: string) {
      const project = registered(registry(), path);
      assertProjectOpenable(project);
      if (typeof source !== "string" || !project.sourceDirectories?.includes(source))
        throw new Error("该来源目录未登记在当前项目中。");
      if (!accessible(source)) throw new Error("来源目录已更改或无法访问。");
      return source;
    },
    removeSavedProject(this: void, path: string) {
      withLock(last, () => {
        const state = registry();
        const project = state.projects.find((entry) => entry.path === path);
        if (!project) throw new Error("Unknown saved project");
        assertProjectOpenable(project);
        if (project.removed) throw new Error("该项目已移除，请刷新列表。");
        // Retain metadata and thread selection for deliberate native re-enrollment.
        project.removed = true;
        if (state.path === path) state.path = null;
        write(last, state);
      });
    },
    registeredPaths: () => registry().projects.map((p) => p.path),
    savedPaths: () => projectCatalog().paths,
    sidebarCachePreview,
    clearSidebarCache,
    readSidebarSnapshot,
    saveSidebarSnapshot,
    projectThreads(path: string, { forNavigation = false } = {}) {
      const project = registered(registry(), path);
      if (forNavigation) assertProjectOpenable(project);
      return snapshot(project.path, project.selection).catalog;
    },
    linkCodexProject(
      path: string,
      name: string,
      sources: string[],
      link: CodexProjectLink,
      importing: boolean,
      replacedId?: string,
    ) {
      if (!accessible(path) || !validProjectName(name)) throw new Error("项目目录或名称无效。");
      withLock(last, () => {
        const state = registry();
        let project = state.projects.find((entry) => entry.path === path);
        if (
          project?.codexLink &&
          project.codexLink.projectId !== link.projectId &&
          project.codexLink.projectId !== replacedId
        )
          throw new Error("此目录已经关联另一个 Codex 项目。");
        if (!project) {
          if (!importing) throw new Error("项目已移除。");
          project = { path, name, sourceDirectories: sources };
          state.projects.push(project);
        } else if (importing) {
          delete project.archived;
          delete project.removed;
          project.sourceDirectories = [
            ...new Set([...(project.sourceDirectories ?? []), ...sources]),
          ];
        } else assertProjectOpenable(registered(state, path));
        if (!importing || !project.codexLink || replacedId) project.codexLink = link;
        write(last, state);
      });
    },
    registerMobileProject(path: string) {
      if (!accessible(path)) throw new Error("Invalid mobile project directory");
      withLock(last, () => {
        const state = registry();
        if (state.projects.some((p) => p.path === path))
          throw new Error("Project already registered");
        write(last, { path: state.path ?? path, projects: [...state.projects, { path }] });
      });
    },
    archiveThreads(path: string, rows: Thread[]) {
      const file = fileFor(path);
      return withLock(file, () => {
        const project = registered(registry(), path);
        assertProjectOpenable(project);
        const { catalog, revision, storedActiveThreadId } = snapshot(path, project.selection);
        for (const row of rows) {
          if (row.id !== catalog.activeThreadId && !isArchived(catalog, row.id))
            applyThreadAction(catalog, row.id, { kind: "archive" }, row);
        }
        write(file, { path, ...catalog, activeThreadId: storedActiveThreadId, revision });
        return catalog;
      });
    },
    async deleteThread(
      path: string,
      id: string,
      remove: () => Promise<void>,
      clearSelection = false,
    ) {
      const file = fileFor(path);
      const release = acquireCatalogLock(file);
      try {
        const project = registered(registry(), path);
        assertProjectOpenable(project);
        const { catalog, revision, storedActiveThreadId } = snapshot(path, project.selection);
        const clear = clearSelection && catalog.activeThreadId === id;
        if ((!clear && catalog.activeThreadId === id) || isArchived(catalog, id))
          throw new Error("该会话当前无法删除。");
        await remove();
        catalog.threads = catalog.threads.filter((row) => row.id !== id);
        if (catalog.migratedFrom)
          catalog.migratedFrom = catalog.migratedFrom.filter((row) => row.id !== id);
        if (catalog.overrides) catalog.overrides = catalog.overrides.filter((row) => row.id !== id);
        write(file, {
          path,
          ...catalog,
          activeThreadId: clear || storedActiveThreadId === id ? null : storedActiveThreadId,
          revision: clear ? randomUUID() : revision,
        });
      } finally {
        release();
      }
    },
    registerMobileThread(path: string, id: string, title: string) {
      const file = fileFor(path);
      withLock(file, () => {
        const project = registered(registry(), path);
        assertProjectOpenable(project);
        const { catalog, revision, storedActiveThreadId } = snapshot(path, project.selection);
        if (!isId(id) || catalog.threads.some((t) => t.id === id))
          throw new Error("Invalid new thread");
        catalog.threads.push({ id, title: shortTitle(catalog.threads.length + 1, title) });
        write(file, {
          path,
          ...catalog,
          activeThreadId: storedActiveThreadId,
          ...(revision && { revision }),
        });
      });
    },
    async importThread(
      path: string,
      title: string,
      resolveId: (
        existing: string | undefined,
        rememberFork: (id: string) => void,
        beginFork: () => void,
      ) => Promise<string>,
      sourceId?: string,
      restoreArchived = false,
      dispatch?: Pick<DesktopToolRequest, "enableDispatchTracking" | "markDispatched">,
    ) {
      // Only callers with an audited resolver supply evidence. Fork receipts are bookkeeping
      // for already-dispatched work and must still be recorded if cancellation arrives late.
      dispatch?.enableDispatchTracking?.();
      const file = fileFor(path);
      const release = acquireCatalogLock(file);
      try {
        const project = registered(registry(), path);
        assertProjectOpenable(project);
        const { catalog, revision, storedActiveThreadId } = snapshot(path, project.selection);
        const existing =
          sourceId && catalog.migratedFrom?.find((row) => row.sourceId === sourceId)?.id;
        if (existing === unconfirmedMigrationFork) throw new MigrationForkBlocked("unconfirmed");
        const save = () =>
          write(file, { path, ...catalog, activeThreadId: storedActiveThreadId, revision });
        let pendingFork: { sourceId: string; id: string } | undefined;
        const id = await resolveId(
          existing,
          (fork) => {
            if (
              pendingFork?.id !== unconfirmedMigrationFork ||
              !isId(fork) ||
              fork === unconfirmedMigrationFork ||
              fork === sourceId
            )
              throw new Error("Invalid migration receipt");
            // Upgrade acknowledged work even after cancellation; do not start new effects here.
            pendingFork.id = fork;
            save();
          },
          () => {
            if (!sourceId || existing || pendingFork) throw new Error("Invalid migration fork");
            if (
              (catalog.migratedFrom?.filter((row) => row.id === unconfirmedMigrationFork).length ??
                0) >= maxUnconfirmedMigrationForks
            )
              throw new MigrationForkBlocked("capacity");
            dispatch?.markDispatched?.();
            pendingFork = { sourceId, id: unconfirmedMigrationFork };
            (catalog.migratedFrom ??= []).push(pendingFork);
            // Record the attempt before sending the RPC. A lost or invalid receipt cannot
            // prove that Core did not fork. Never clear or evict this record to allow retry.
            save();
          },
        );
        if (pendingFork?.id === unconfirmedMigrationFork)
          throw new Error("Missing migration receipt");
        assertProjectOpenable(registered(registry(), path));
        if (!isId(id)) throw new Error("Target thread unavailable");
        const archived = isArchived(catalog, id);
        if (archived && !restoreArchived) throw new Error("Target thread is archived");
        if (archived) applyThreadAction(catalog, id, { kind: "restore" });
        const adding = !catalog.threads.some((row) => row.id === id);
        if (adding) {
          catalog.threads.push({ id, title: shortTitle(catalog.threads.length + 1, title) });
        }
        if (adding || archived) {
          dispatch?.markDispatched?.();
          save();
        }
        return id;
      } finally {
        release();
      }
    },
    // Only callers holding a verified result of a consented local Git write call this.
    // Do not set the last workspace or reset any previously saved route on enrollment.
    registerCreatedWorktree(this: void, path: string) {
      if (!accessible(path)) throw new Error("Expected a canonical worktree directory");
      withLock(last, () => {
        const state = registry();
        if (state.projects.some((entry) => entry.path === path))
          throw new Error("This worktree path is already registered");
        write(last, { ...state, projects: [...state.projects, { path }] });
      });
    },
    archiveProject(this: void, path: string) {
      withLock(last, () => {
        const state = registry();
        if (state.path === path) throw new Error("当前项目不能归档。");
        const project = registered(state, path);
        if (project.archived) throw new Error("该项目已归档，请刷新列表。");
        project.archived = true;
        write(last, state);
      });
    },
    prepareSelection,
    select(path: string, threadId?: null) {
      return prepareSelection(path, threadId).commit();
    },
    commitRoute(
      path: string,
      expectedActive: string | null,
      id: string | null,
      verifiedDiscovery = false,
    ) {
      withLock(last, () => {
        const state = registry();
        const project = registered(state, path);
        assertProjectOpenable(project);
        withLock(fileFor(project.path), () => {
          const { catalog, revision } = snapshot(project.path, project.selection);
          if (catalog.activeThreadId !== expectedActive)
            throw new Error("Project selection has changed");
          if (id !== null && isArchived(catalog, id)) throw new Error("此会话已归档，请先恢复。");
          const discovered = id !== null && !catalog.threads.some((t) => t.id === id);
          if (discovered && project.codexLink?.shareThreads === false)
            throw new Error("此项目已关闭共享会话列表。");
          if (id !== catalog.activeThreadId) {
            if (discovered && !verifiedDiscovery) throw new Error("Unknown saved thread");
            project.selection = { id, revision, ...(discovered ? { discovered: true } : {}) };
          }
          write(last, { ...state, path: project.path });
        });
      });
    },
    thread(path: string): string | undefined {
      return list(path).activeThreadId ?? undefined;
    },
    list,
    editProjectThread(
      path: string,
      id: string,
      action: ThreadAction,
      discovered?: Thread,
      clearSelection = false,
    ) {
      if (!isId(id)) throw new Error("会话标识无效。");
      const file = fileFor(path);
      return withLock(file, () => {
        const project = registered(registry(), path);
        const { catalog, revision, storedActiveThreadId } = snapshot(path, project.selection);
        const clear = clearSelection && action.kind === "archive" && catalog.activeThreadId === id;
        if (clear) catalog.activeThreadId = null;
        applyThreadAction(catalog, id, action, discovered);
        // Metadata edits must not supersede a registry route, especially a discovered one.
        write(file, {
          path,
          ...catalog,
          activeThreadId: clear ? null : storedActiveThreadId,
          ...(clear ? { revision: randomUUID() } : revision !== null ? { revision } : {}),
        });
        return catalog;
      });
    },
    activate(path: string, id: string | null) {
      mutate(path, (catalog) => {
        if (id !== null && isArchived(catalog, id)) throw new Error("此会话已归档，请先恢复。");
        if (id !== null && !catalog.threads.some((thread) => thread.id === id))
          throw new Error("Unknown thread for this workspace");
        catalog.activeThreadId = id;
      });
    },
    bind(path: string, id: string, title?: string) {
      if (!isId(id)) throw new Error("Expected a non-empty thread id");
      mutate(path, (catalog) => {
        if (catalog.activeThreadId !== null)
          throw new Error("Workspace already has an active thread");
        if (catalog.threads.some((thread) => thread.id === id))
          throw new Error("Thread already exists in this workspace");
        catalog.threads.push({ id, title: shortTitle(catalog.threads.length + 1, title) });
        catalog.activeThreadId = id;
      });
    },
  };
}
export type ThreadStore = ReturnType<typeof createThreadStore>;
