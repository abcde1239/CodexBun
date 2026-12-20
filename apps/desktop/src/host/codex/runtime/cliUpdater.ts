import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { CliUpdateNotice, CliUpdateState } from "../../../shared/app/cliManagement.ts";
import { acquireEnvironmentLock } from "../../platform/storage/fileLease.ts";
import {
  compareVersions,
  isStableVersion,
  latestVersion,
  pathVersion,
  stageRelease,
} from "./cliUpdaterPackage.ts";
import { pruneReleases } from "./cliUpdaterPrune.ts";

const day = 24 * 60 * 60 * 1_000;
type Receipt = {
  version: string | null;
  releaseId: string | null;
  previous: string | null;
  enabled: boolean;
  generation: string | null;
  checkedAt: number | null;
  attempt: string | null;
  error: string | null;
};
const empty: Receipt = {
  version: null,
  releaseId: null,
  previous: null,
  enabled: false,
  generation: null,
  checkedAt: null,
  attempt: null,
  error: null,
};
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const validId = (id: unknown) => typeof id === "string" && uuid.test(id);
type Progress = {
  forced: boolean;
  generation: string | null;
  phase: "checking" | "updating";
};
const pending = new Map<string, { progress: Progress; completion: Promise<CliUpdateState> }>();

function readReceipt(file: string): Receipt {
  let value: Receipt;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty;
    throw error;
  }
  if (
    value &&
    typeof value.enabled === "boolean" &&
    (value.version === null || isStableVersion(value.version)) &&
    (value.releaseId === null || validId(value.releaseId)) &&
    (value.releaseId === null) === (value.version === null) &&
    (value.previous === null || typeof value.previous === "string") &&
    (value.generation === null || validId(value.generation)) &&
    (value.checkedAt === null || Number.isSafeInteger(value.checkedAt)) &&
    (value.attempt === null || validId(value.attempt)) &&
    (value.error === null || typeof value.error === "string")
  )
    return value;
  throw new Error("无法读取 CLI 更新记录。");
}

function replaceReceipt(file: string, data: Receipt) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

const message = (error: unknown) => (error instanceof Error ? error.message : "CLI 更新失败。");

async function withLease<T>(file: string, timeout: number, work: () => T | Promise<T>): Promise<T> {
  const until = Date.now() + timeout;
  let unlock;
  for (;;) {
    try {
      unlock = await acquireEnvironmentLock(file);
      break;
    } catch (error) {
      if (Date.now() >= until) throw error;
      await delay(100);
    }
  }
  try {
    return await work();
  } finally {
    await unlock();
  }
}

function directory(receipt: Receipt) {
  return receipt.version && receipt.releaseId ? `${receipt.version}-${receipt.releaseId}` : null;
}

export function createCliUpdater(userData: string, onNotice?: (notice: CliUpdateNotice) => void) {
  function publish(notice: CliUpdateNotice) {
    try {
      onNotice?.(notice);
    } catch {
      /* Window lifetime must not affect installation. */
    }
  }
  const root = resolve(userData, "codex-cli-updater");
  const stateFile = join(root, "state.json");
  const stage = join(root, "staging");
  const home = join(stage, "probe-home");
  const versions = join(root, "versions");
  const load = () => readReceipt(stateFile);
  async function ensurePrivateDirectory(folder: string) {
    await mkdir(folder, { recursive: true });
    const expected = join(await realpath(userData), relative(resolve(userData), folder));
    if (relative(expected, await realpath(folder))) throw new Error("CLI 更新目录已重定向。");
  }
  function binary(receipt: Receipt) {
    const name = directory(receipt);
    if (!name) return null;
    const path = join(versions, name, "bin", "codex.exe");
    return statSync(path, { throwIfNoEntry: false })?.isFile() ? path : null;
  }
  function activeBinary() {
    try {
      return binary(load());
    } catch {
      return null;
    }
  }
  function snapshot(job?: Progress): CliUpdateState {
    try {
      const receipt = load();
      const phase = job && job.generation === receipt.generation ? job.phase : undefined;
      return {
        enabled: receipt.enabled,
        phase: phase ?? (receipt.error ? "error" : "idle"),
        version: binary(receipt) ? receipt.version : null,
        checkedAt: receipt.checkedAt,
        error: phase ? null : receipt.error,
      };
    } catch (error) {
      return {
        enabled: false,
        phase: "error",
        version: null,
        checkedAt: null,
        error: message(error),
      };
    }
  }
  const read = () => snapshot(pending.get(root)?.progress);
  async function edit(change: (receipt: Receipt) => Receipt) {
    await ensurePrivateDirectory(root);
    await withLease(join(root, "state.lock"), 5_000, () => {
      const current = load();
      const next = change(current);
      if (next !== current) replaceReceipt(stateFile, next);
    });
  }
  async function setEnabled(enabled: boolean) {
    if (typeof enabled !== "boolean") throw new Error("无效的 CLI 自动更新设置。");
    await edit((receipt) => ({ ...receipt, enabled }));
    return read();
  }
  async function useSystem() {
    // Invalidate even a forced update that was downloading when the user restored PATH.
    await edit((receipt) => ({
      ...empty,
      previous: directory(receipt) ?? receipt.previous,
      generation: randomUUID(),
    }));
    return read();
  }
  function due(checkedAt: number | null) {
    const elapsed = checkedAt === null ? day : Date.now() - checkedAt;
    return elapsed >= day || elapsed < 0;
  }

  async function update(job: Progress, before: Receipt) {
    await ensurePrivateDirectory(root);
    await withLease(join(root, "install.lock"), 600_000, async () => {
      const receipt = load();
      const authorized = (current: Receipt) =>
        current.generation === job.generation && (job.forced || current.enabled);
      if (
        receipt.attempt !== before.attempt ||
        !authorized(receipt) ||
        (!job.forced && !due(receipt.checkedAt))
      )
        return;
      const attempt = randomUUID();
      try {
        // One kernel lease owns staging, including remnants of an interrupted extraction.
        await rm(stage, { recursive: true, force: true });
        await mkdir(home, { recursive: true });
        const candidate = await latestVersion();
        const installed = binary(receipt);
        const path = installed ? null : await pathVersion(home);
        const canInstall =
          (!receipt.version || compareVersions(candidate, receipt.version) >= 0) &&
          (!installed || candidate !== receipt.version) &&
          (!path || compareVersions(candidate, path) >= 0);
        let staged: string | null = null;
        if (canInstall) {
          job.phase = "updating";
          const previousVersion = installed ? receipt.version : path;
          if (previousVersion && compareVersions(candidate, previousVersion) > 0)
            publish({ phase: "updating", version: candidate });
          staged = await stageRelease(candidate, stage, home);
          // The system CLI may itself have updated during a large first download.
          const currentPath = installed ? null : await pathVersion(home);
          if (currentPath && compareVersions(candidate, currentPath) < 0) staged = null;
        }
        // State mutation has a separate short lease so opting out never waits on the network.
        await ensurePrivateDirectory(versions);
        await edit((current) => {
          if (!authorized(current)) return current;
          const checked = { ...current, checkedAt: Date.now(), attempt, error: null };
          if (!staged) return checked;
          // Only the receipt rename selects the new immutable release for future sessions.
          renameSync(staged, join(versions, `${candidate}-${attempt}`));
          return {
            ...checked,
            version: candidate,
            releaseId: attempt,
            previous: directory(current) ?? current.previous,
          };
        });
      } catch (error) {
        await edit((current) =>
          !authorized(current)
            ? current
            : { ...current, checkedAt: Date.now(), attempt, error: message(error) },
        );
      } finally {
        await rm(stage, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
      }
    });
    return snapshot();
  }

  function check(force: boolean): Promise<CliUpdateState> {
    if (typeof force !== "boolean") throw new Error("无效的 CLI 更新请求。");
    let before: Receipt;
    try {
      before = load();
    } catch {
      return Promise.resolve(snapshot());
    }
    const running = pending.get(root);
    if (running) {
      if (running.progress.generation !== before.generation) {
        if (!force && !before.enabled) return Promise.resolve(snapshot());
        return running.completion.then(() =>
          load().generation === before.generation ? check(force) : snapshot(),
        );
      }
      running.progress.forced ||= force;
      return running.completion;
    }
    if (!force && (!before.enabled || !due(before.checkedAt))) return Promise.resolve(snapshot());
    const progress: Progress = { forced: force, phase: "checking", generation: before.generation };
    const completion = update(progress, before)
      .catch((error: unknown): CliUpdateState => ({
        ...snapshot(),
        phase: "error",
        error: message(error),
      }))
      .finally(() => {
        pending.delete(root);
        if (progress.phase === "updating") publish(null);
      });
    pending.set(root, { progress, completion });
    return completion;
  }

  async function pruneAtStartup(protectedBinaries: readonly string[]) {
    if (!statSync(versions, { throwIfNoEntry: false })?.isDirectory()) return;
    await ensurePrivateDirectory(root);
    await withLease(join(root, "install.lock"), 5_000, async () => {
      const state = load();
      await pruneReleases(userData, [directory(state), state.previous], protectedBinaries);
    });
  }
  return { read, activeBinary, setEnabled, useSystem, check, pruneAtStartup };
}
