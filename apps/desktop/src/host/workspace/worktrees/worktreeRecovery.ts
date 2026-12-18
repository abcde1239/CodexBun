import { randomUUID, createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, writeFile, unlink } from "node:fs/promises";
import {
  mkdirSync,
  writeFileSync,
  statSync,
  readdirSync,
  renameSync,
  unlinkSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { openRepo } from "../../tools/git/repository.ts";
import { acquireEnvironmentLock } from "../../platform/storage/fileLease.ts";
import {
  captureWorktreeIdentity,
  reclaimWorktree,
  restoreWorktree,
} from "../../tools/git/worktreeSnapshot.ts";
import {
  recoveryAges,
  recoveryKeepCounts,
  type WorktreeRecoveryState,
  type WorktreeRecoveryPolicy,
} from "../../../shared/git/worktreeRecovery.ts";

type Entry = {
  id: string;
  repo: string;
  path: string;
  identity: string;
  created: number;
  savedAt: number | null;
};
type Journal = { policy: WorktreeRecoveryPolicy; trees: Entry[] };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const day = 86400000;
const initial = (): Journal => ({
  policy: { enabled: false, days: 30, revision: "initial" },
  trees: [],
});
const validPolicy = (p: WorktreeRecoveryPolicy) =>
  p &&
  typeof p.enabled === "boolean" &&
  recoveryAges.includes(p.days) &&
  (p.keepRecent === undefined || recoveryKeepCounts.includes(p.keepRecent)) &&
  typeof p.revision === "string";
async function present(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}
export function createWorktreeRecovery(
  userData: string,
  idle: (path: string) => boolean,
  registered: (repo: string, path: string) => boolean,
  now: () => number = Date.now,
  registeredPaths: () => string[] = () => [],
  onChanged?: (path: string) => void,
) {
  const root = join(userData, "worktree-recovery");
  const managed = join(userData, "worktrees");
  const file = join(root, "records.json");
  const snapshot = (e: Entry) => join(root, "snapshots", e.id);
  const marker = (path: string) =>
    join(root, "activity", createHash("sha256").update(path).digest("hex"));
  function notify(path: string) {
    try {
      onChanged?.(path);
    } catch (err) {
      console.warn("无法通知窗口重新读取工作树目录。", err);
    }
  }
  const opened = new Map<string, number>();
  const activeFolder = (path: string) => marker(path) + ".leases";
  function lease(path: string, kind: "open" | "move") {
    const dir = activeFolder(path);
    mkdirSync(dir, { recursive: true });
    if (realpathSync.native(dir) !== dir) throw new Error("工作树活动目录已变化。");
    const target = join(dir, kind + "-" + process.pid + "-" + randomUUID());
    writeFileSync(target, "", { flag: "wx", mode: 0o600 });
    return () => unlinkSync(target);
  }
  function otherHolder(path: string, kind: "open" | "move") {
    for (const name of readdirSync(activeFolder(path))) {
      const [role, pid] = name.split("-");
      if (role !== kind) continue;
      if (!/^[1-9][0-9]*$/.test(pid)) return true;
      try {
        process.kill(Number(pid), 0);
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ESRCH") return true;
      }
    }
    return false;
  }
  const openLeases = new Map<string, () => void>();
  function enter(path: string) {
    if (dirname(path) !== managed) return;
    if (!opened.has(path)) {
      const release = lease(path, "open");
      try {
        if (otherHolder(path, "move")) throw new Error("工作树正在回收或恢复。");
        if (realpathSync.native(path) !== path) throw new Error("工作树路径已变化。");
        touch(path);
        openLeases.set(path, release);
      } catch (error) {
        release();
        throw error;
      }
    }
    opened.set(path, (opened.get(path) ?? 0) + 1);
  }
  function leave(path: string) {
    const count = opened.get(path);
    if (!count) return;
    if (count > 1) {
      opened.set(path, count - 1);
      return;
    }
    try {
      touch(path);
    } finally {
      try {
        openLeases.get(path)?.();
      } finally {
        opened.delete(path);
        openLeases.delete(path);
      }
    }
  }
  async function moving<T>(path: string, fn: () => Promise<T>) {
    const release = lease(path, "move");
    try {
      if (otherHolder(path, "open")) throw new Error("另一个 CodexBun 窗口正在使用工作树。");
      return await fn();
    } finally {
      release();
    }
  }
  async function read(): Promise<Journal> {
    let json: string;
    try {
      json = await readFile(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return initial();
      throw err;
    }
    const j: Journal = JSON.parse(json);
    if (
      !validPolicy(j.policy) ||
      !Array.isArray(j.trees) ||
      !j.trees.every(
        (e) =>
          e &&
          uuid.test(e.id) &&
          isAbsolute(e.repo) &&
          dirname(e.path) === managed &&
          typeof e.identity === "string" &&
          Number.isFinite(e.created) &&
          (e.savedAt === null || Number.isFinite(e.savedAt)),
      )
    )
      throw new Error("工作树回收记录无法读取。");
    return j;
  }
  async function save(j: Journal) {
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(tmp, JSON.stringify(j), { flag: "wx", mode: 0o600 });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  async function locked<T>(fn: (j: Journal) => Promise<T>) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const release = await acquireEnvironmentLock(file + ".lock");
    try {
      return await fn(await read());
    } finally {
      await release();
    }
  }
  function view(j: Journal): WorktreeRecoveryState {
    return {
      ...j.policy,
      snapshots: j.trees.flatMap((e) =>
        e.savedAt === null ? [] : [{ id: e.id, path: e.path, repo: e.repo, savedAt: e.savedAt }],
      ),
    };
  }
  async function candidate(path: string, known: Set<string>) {
    if (!known.has(path) || dirname(path) !== managed) return;
    const checkout = await openRepo(path).catch(() => null);
    if (!checkout || checkout.root !== path) return;
    const repo = dirname(checkout.commonDir);
    if (repo !== path && known.has(repo) && registered(repo, path)) return { path, repo };
  }
  async function state() {
    const j = await read();
    const known = new Set(registeredPaths()),
      enrolled = new Set(j.trees.map((e) => e.path));
    const candidates = [];
    for (const path of known) {
      if (enrolled.has(path) || dirname(path) !== managed) continue;
      const result = await candidate(path, known);
      if (result) candidates.push(result);
    }
    return { ...view(j), candidates };
  }
  function touch(path: string) {
    if (dirname(path) !== managed) return;
    const p = marker(path);
    mkdirSync(dirname(p), { recursive: true });
    if (realpathSync.native(dirname(p)) !== dirname(p)) throw new Error("工作树活动目录已变化。");
    const tmp = p + "." + randomUUID();
    writeFileSync(tmp, "", { flag: "wx", mode: 0o600 });
    renameSync(tmp, p);
  }
  function lastUse(e: Entry) {
    try {
      return Math.max(e.created, statSync(marker(e.path)).mtimeMs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return e.created;
      throw err;
    }
  }
  async function retainedTrees(j: Journal) {
    const keep = j.policy.keepRecent ?? 0;
    const retained = new Set<string>();
    if (!keep) return retained;
    const recent = j.trees
      .filter((e) => e.savedAt === null)
      .map((entry) => ({ entry, used: lastUse(entry) }))
      .sort(
        (a, b) =>
          b.used - a.used ||
          b.entry.created - a.entry.created ||
          a.entry.id.localeCompare(b.entry.id),
      );
    const perRepo = new Map<string, number>();
    for (const { entry } of recent) {
      const count = perRepo.get(entry.repo) ?? 0;
      if (count >= keep || !registered(entry.repo, entry.path)) continue;
      if (
        (await captureWorktreeIdentity(entry.repo, entry.path).catch(() => null)) !== entry.identity
      )
        continue;
      retained.add(entry.id);
      perRepo.set(entry.repo, count + 1);
    }
    return retained;
  }
  return {
    enter,
    leave,
    holdNavigation(path: string) {
      if (dirname(path) !== managed) return;
      enter(path);
      return () => leave(path);
    },
    async enroll(this: void, repo: string, path: string) {
      if (dirname(path) !== managed) return;
      const identity = await captureWorktreeIdentity(repo, path);
      await locked(async (j) => {
        if (j.trees.some((row) => row.path === path)) throw new Error("工作树路径已有恢复记录。");
        j.trees.push({ id: randomUUID(), repo, path, identity, created: now(), savedAt: null });
        await save(j);
      });
    },
    state,
    async adopt(this: void, { path, repo }: { path: string; repo: string }) {
      const selected = await candidate(path, new Set(registeredPaths()));
      if (!selected || selected.repo !== repo)
        throw new Error("工作树归属或共享状态已变化，请刷新。");
      const identity = await captureWorktreeIdentity(repo, path);
      await locked(async (j) => {
        if (!registered(repo, path) || j.trees.some((e) => e.path === path))
          throw new Error("工作树登记已变化，请刷新。");
        j.trees.push({ id: randomUUID(), repo, path, identity, created: now(), savedAt: null });
        await save(j);
      });
      return state();
    },
    setPolicy(this: void, p: WorktreeRecoveryPolicy) {
      if (!validPolicy(p)) throw new Error("无效的工作树回收设置。");
      return locked(async (j) => {
        if (j.policy.revision !== p.revision) throw new Error("回收设置已更改，请刷新。");
        j.policy = {
          enabled: p.enabled,
          days: p.days,
          keepRecent: p.keepRecent ?? j.policy.keepRecent ?? 0,
          revision: randomUUID(),
        };
        await save(j);
        return view(j);
      });
    },
    async collect(this: void) {
      const previous = await read();
      if (!previous.policy.enabled) return { state: view(previous), collected: 0, skipped: 0 };
      return locked(async (j) => {
        let collected = 0,
          skipped = 0;
        const cutoff = now() - day * j.policy.days;
        if (j.policy.enabled) {
          const retained = await retainedTrees(j);
          for (const e of j.trees) {
            if (e.savedAt !== null || retained.has(e.id) || lastUse(e) > cutoff) continue;
            const assertIdle = () => {
              if (!registered(e.repo, e.path) || !idle(e.path) || lastUse(e) > cutoff)
                throw new Error("工作树仍在使用中。");
            };
            try {
              assertIdle();
            } catch {
              skipped++;
              continue;
            }
            await mkdir(dirname(snapshot(e)), { recursive: true, mode: 0o700 });
            if (
              (await present(snapshot(e))) ||
              (await captureWorktreeIdentity(e.repo, e.path).catch(() => null)) !== e.identity
            ) {
              skipped++;
              continue;
            }
            // Journal the intent before touching Git. An uncertain outcome remains visible for recovery.
            e.savedAt = now();
            await save(j);
            try {
              await moving(e.path, () => reclaimWorktree(e, snapshot(e), assertIdle));
              collected++;
              notify(e.path);
            } catch {
              if (
                !(await present(snapshot(e))) &&
                (await captureWorktreeIdentity(e.repo, e.path).catch(() => null)) === e.identity
              ) {
                e.savedAt = null;
                await save(j);
              }
              skipped++;
            }
          }
        }
        return { state: view(j), collected, skipped };
      });
    },
    restore(id: string) {
      return locked(async (j) => {
        const e = j.trees.find((row) => row.id === id && row.savedAt !== null);
        if (!e) throw new Error("恢复快照已变化，请刷新。");
        const assertIdle = () => {
          if (!idle(e.path)) throw new Error("工作树正在使用，请稍后恢复。");
        };
        assertIdle();
        if (await present(snapshot(e)))
          await moving(e.path, () => restoreWorktree(e, snapshot(e), assertIdle));
        // A previous restore can have completed before the journal was updated.
        const identity = await captureWorktreeIdentity(e.repo, e.path);
        if (identity !== e.identity) throw new Error("原路径身份已变化，请核对快照。");
        e.identity = identity;
        e.created = now();
        e.savedAt = null;
        await save(j);
        notify(e.path);
        return view(j);
      });
    },
  };
}
