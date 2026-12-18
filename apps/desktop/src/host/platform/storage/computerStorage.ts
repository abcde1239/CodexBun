import {
  storageManifest,
  MiB,
  sha256,
  fileName,
  ownership,
  maxPayload,
  validLabel,
  validPolicy,
  type Label,
  type FileRecord,
  type State,
  type Task,
  type NativeFiles,
} from "./computerStorageManifest.ts";
import { summarizeInventory, evictionPlan } from "./computerStoragePolicy.ts";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  defaultComputerStoragePolicy,
  type ComputerStorageEntry,
  type ComputerStorageInventory,
  type ComputerStorageRequest,
  type ComputerStorageResult,
} from "../../../shared/computer/computerStorage.ts";
import { openWindowsArchiveFiles } from "../windows/archivedStorageFiles.ts";
import { acquireEnvironmentLock } from "./fileLease.ts";
import {
  checkParents,
  digest,
  digestFile,
  identity,
  physical,
  stamp,
  stat,
} from "./computerStorageFiles.ts";

const previewLifetime = 5 * 60_000;
type Scan = { row: ComputerStorageEntry; fingerprint?: string };
type Context = {
  userData: string;
  now?: () => number;
  drivers?: () => Promise<{ entries: ComputerStorageEntry[]; partial: boolean }>;
};

type ComputerComponent = Label & {
  capability: string;
  version: string;
  compatibility: string;
  runtime: string;
  bytes: number;
  sha256: string;
  prepare: () => Promise<Uint8Array>;
};

function createComputerStorage(context: Context) {
  if (!isAbsolute(context.userData))
    throw new Error("Computer storage requires an absolute data directory.");
  const userData = resolve(context.userData);
  const root = join(userData, "computer-storage");
  const { index, pathOf, state, save } = storageManifest(root);
  const writeLock = join(root, "write.lock");
  const time = context.now ?? Date.now;
  const activeTasks = new Set<string>();
  const references = new Map<string, number>();
  const versions = new Map<string, string>();
  const previews = new Map<string, { expires: number; candidates: Map<string, string> }>();
  let queue: Promise<unknown> = Promise.resolve();

  function serial<T>(write: boolean, run: (windows?: NativeFiles) => Promise<T> | T) {
    const result = queue.then(async () => {
      const windows =
        process.platform === "win32" && typeof Bun !== "undefined"
          ? await openWindowsArchiveFiles()
          : undefined;
      try {
        if (!write) return await run(windows);
        if (!stat(userData)) mkdirSync(userData, { recursive: true });
        checkParents(userData, windows?.physical.bind(windows));
        if (!stat(root)) {
          try {
            mkdirSync(root, { mode: 0o700 });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          }
        }
        checkParents(root, windows?.physical.bind(windows));
        if (stat(writeLock)) physical(writeLock, false, windows?.physical.bind(windows));
        const unlock = await acquireEnvironmentLock(writeLock);
        try {
          return await run(windows);
        } finally {
          await unlock();
        }
      } finally {
        windows?.close();
      }
    });
    queue = result.catch(() => {});
    return result;
  }

  function busy(record: FileRecord, value: State) {
    if (
      references.has(record.key) ||
      record.owners?.some((pid) => pid !== process.pid && isProcessAlive(pid))
    )
      return true;
    if (!record.task) return false;
    const task = value.tasks.find((entry) => entry.id === record.task);
    return !task || busyTask(task);
  }

  function busyTask(task: Task) {
    return activeTasks.has(task.id) || (task.pid !== process.pid && isProcessAlive(task.pid));
  }

  function scan(record: FileRecord, value: State, windows?: NativeFiles, verify = false): Scan {
    const row: ComputerStorageEntry = {
      key: record.key,
      kind: record.kind,
      application: record.application,
      purpose: record.purpose,
      bytes: 0,
      lastUsedAt: record.lastUsedAt,
      protection: null,
      ...(record.retainedReason ? { retainedReason: record.retainedReason } : {}),
    };
    const path = pathOf(record);
    try {
      const parents = checkParents(dirname(path), windows?.physical.bind(windows));
      const info = physical(path, false, windows?.physical.bind(windows));
      row.bytes = Number(info.size);
      const actualStamp = stamp(info);
      if (busy(record, value)) row.protection = "active";
      else if (
        actualStamp !== record.stamp ||
        (verify && digestFile(path, actualStamp) !== record.hash)
      )
        row.protection = "modified";
      else return { row, fingerprint: digest(JSON.stringify([record, parents, actualStamp])) };
    } catch {
      row.protection = "unknown";
    }
    return { row };
  }

  function discard(record: FileRecord, value: State, fingerprint: string, windows?: NativeFiles) {
    const path = pathOf(record);
    const verify = () => {
      const recorded = state(windows);
      const owner = recorded.records.find((entry) => entry.key === record.key);
      if (
        !owner ||
        JSON.stringify(owner) !== JSON.stringify(record) ||
        scan(owner, recorded, windows, true).fingerprint !== fingerprint
      )
        throw new Error("电脑操控文件已变化或正在使用。");
    };
    if (windows) windows.remove(path, index, index, verify);
    else {
      verify();
      unlinkSync(path);
    }
    value.records = value.records.filter((candidate) => candidate !== record);
    return record.bytes;
  }

  function unowned(value: State, windows?: NativeFiles) {
    if (!stat(root)) return false;
    const known = new Set(value.records.map(pathOf));
    let partial = false;
    for (const name of readdirSync(root)) {
      if (name === "state.json" || name === "write.lock") continue;
      const path = join(root, name);
      if (known.has(path)) continue;
      if (name.startsWith("task-") && value.tasks.some((task) => `task-${task.id}` === name)) {
        try {
          physical(path, true, windows?.physical.bind(windows));
          if (readdirSync(path).some((file) => !known.has(join(path, file)))) partial = true;
        } catch {
          partial = true;
        }
      } else partial = true;
    }
    return partial;
  }

  async function inventory(windows?: NativeFiles): Promise<ComputerStorageInventory> {
    let entries: ComputerStorageEntry[] = [];
    let status: ComputerStorageInventory["status"] = "ready";
    let policy = { ...defaultComputerStoragePolicy };
    let managedRead = false;
    try {
      const value = state(windows);
      managedRead = true;
      policy = value.policy;
      entries = value.records.map((record) => scan(record, value, windows).row);
      if (entries.some((row) => row.protection === "unknown") || unowned(value, windows))
        status = "partial";
    } catch {
      status = "unavailable";
    }
    if (context.drivers) {
      try {
        const drivers = await context.drivers();
        entries.push(...drivers.entries);
        if (drivers.entries.length && !managedRead) status = "partial";
        else if (drivers.partial && managedRead) status = "partial";
      } catch {
        if (managedRead) status = "partial";
      }
    }
    return summarizeInventory(status, entries, policy);
  }
  function sweep(value: State, windows?: NativeFiles, reservation = 0) {
    const { components, required } = evictionPlan(value, versions, time());
    let used = components.reduce((sum, record) => sum + scan(record, value, windows).row.bytes, 0);
    for (const record of components) {
      if (!required(record) && used + reservation <= value.policy.budgetMiB * MiB) break;
      const candidate = scan(record, value, windows);
      if (candidate.fingerprint) {
        try {
          used -= discard(record, value, candidate.fingerprint, windows);
        } catch {
          // A protected, changed, or locked file cannot be reclaimed to meet a soft budget.
        }
      }
    }
    return used + reservation <= value.policy.budgetMiB * MiB;
  }

  function cleanTasks(value: State, windows?: NativeFiles, selected?: string) {
    for (const task of value.tasks) {
      if (selected !== undefined && task.id !== selected) continue;
      if (busyTask(task)) continue;
      for (const record of value.records.filter((candidate) => candidate.task === task.id)) {
        if (!stat(pathOf(record))) {
          value.records = value.records.filter((candidate) => candidate !== record);
          continue;
        }
        const candidate = scan(record, value, windows);
        if (candidate.fingerprint) {
          try {
            discard(record, value, candidate.fingerprint, windows);
          } catch {
            // Leave a record in inventory if the file could not be removed.
          }
        }
      }
      if (value.records.some((record) => record.task === task.id)) continue;
      const directory = join(root, `task-${task.id}`);
      try {
        if (stat(directory)) {
          if (
            identity(physical(directory, true, windows?.physical.bind(windows))) !==
            task.directoryIdentity
          )
            continue;
          // rmdir never removes unknown files, even when they are inside a task directory.
          rmdirSync(directory);
        }
        value.tasks = value.tasks.filter((candidate) => candidate !== task);
      } catch {
        // Keep the incomplete ownership record for inspection.
      }
    }
  }

  async function maintain() {
    if (!stat(index)) return;
    await serial(true, (windows) => {
      const value = state(windows);
      const prior = JSON.stringify(value);
      cleanTasks(value, windows);
      sweep(value, windows);
      if (JSON.stringify(value) !== prior) save(value, windows);
    });
  }

  function uniqueKeys(keys: string[]) {
    if (
      !Array.isArray(keys) ||
      keys.length === 0 ||
      keys.length > 500 ||
      keys.some((key) => typeof key !== "string" || !ownership.test(key)) ||
      new Set(keys).size !== keys.length
    )
      throw new Error("请选择有效的电脑操控文件。");
    return keys;
  }

  async function manage(request: ComputerStorageRequest): Promise<ComputerStorageResult> {
    switch (request?.action) {
      case "inventory":
        return serial(false, async (windows) => ({
          action: "inventory",
          inventory: await inventory(windows),
        }));
      case "savePolicy":
        if (!validPolicy(request.policy)) throw new Error("自动清理设置超出允许范围。");
        return serial(true, async (windows) => {
          const value = state(windows);
          value.policy = {
            budgetMiB: request.policy.budgetMiB,
            unusedDays: request.policy.unusedDays,
          };
          save(value, windows);
          const count = value.records.length;
          sweep(value, windows);
          if (value.records.length !== count) save(value, windows);
          return { action: "savePolicy", inventory: await inventory(windows) };
        });
      case "preview":
        return serial(false, (windows) => {
          const keys = uniqueKeys(request.keys);
          const value = state(windows);
          const records = keys.map((key) => value.records.find((record) => record.key === key));
          if (keys.length > 1 && records.some((record) => record?.kind === "diagnostic"))
            throw new Error("保留的记录只能逐项清理。");
          const candidates = new Map<string, string>();
          const entries: ComputerStorageEntry[] = [];
          for (const record of records) {
            if (!record) continue;
            const result = scan(record, value, windows, true);
            if (!result.fingerprint) continue;
            candidates.set(record.key, result.fingerprint);
            entries.push(result.row);
          }
          const version = randomUUID();
          for (const [previous, snapshot] of previews) {
            if (snapshot.expires <= time() || previews.size >= 32) previews.delete(previous);
          }
          previews.set(version, { expires: time() + previewLifetime, candidates });
          return {
            action: "preview",
            version,
            entries,
            estimatedBytes: entries.reduce((sum, row) => sum + row.bytes, 0),
          };
        });
      case "confirm": {
        const keys = uniqueKeys(request.keys);
        // Consume before awaiting the writer; a concurrent replay can't acquire the same preview.
        const preview = previews.get(request.version);
        previews.delete(request.version);
        const valid =
          preview &&
          typeof request.version === "string" &&
          preview.expires > time() &&
          keys.length === preview.candidates.size &&
          keys.every((key) => preview.candidates.has(key));
        if (!valid)
          return serial(false, async (windows) => ({
            action: "confirm",
            status: "stale",
            deletedCount: 0,
            deletedBytes: 0,
            skipped: [],
            failed: [],
            inventory: await inventory(windows),
          }));
        return serial(true, async (windows) => {
          const value = state(windows);
          const result: Extract<ComputerStorageResult, { action: "confirm" }> = {
            action: "confirm",
            status: "completed",
            deletedCount: 0,
            deletedBytes: 0,
            skipped: [],
            failed: [],
            inventory: undefined as unknown as ComputerStorageInventory,
          };
          if (preview.expires <= time()) result.status = "stale";
          else
            for (const key of keys) {
              const record = value.records.find((entry) => entry.key === key);
              if (!record || !stat(pathOf(record))) {
                result.skipped.push({ key, reason: "missing" });
                continue;
              }
              const current = scan(record, value, windows, true);
              if (!current.fingerprint || current.fingerprint !== preview.candidates.get(key)) {
                result.skipped.push({ key, reason: current.row.protection ?? "modified" });
                continue;
              }
              try {
                result.deletedBytes += discard(record, value, current.fingerprint, windows);
                result.deletedCount++;
              } catch {
                result.failed.push(key);
              }
            }
          if (result.deletedCount) {
            try {
              save(value, windows);
            } catch (error) {
              // Removal already happened. Preserve the actual byte receipt; inventory will
              // report the stale ownership record as partial until it can be repaired.
              console.warn("Could not update computer storage after removing files", error);
            }
          }
          result.inventory = await inventory(windows);
          return result;
        });
      }
      default:
        throw new Error("未知的电脑操控存储操作。");
    }
  }

  async function beginTemporary(label: Label) {
    if (!validLabel(label)) throw new Error("Missing computer task storage purpose.");
    const id = randomUUID();
    const directory = join(root, `task-${id}`);
    await serial(true, (windows) => {
      const value = state(windows);
      // Reserve the task before creating any payload files. An interruption between the
      // two writes leaves an empty directory with no trusted identity, which is protected.
      const task = { ...label, id, pid: process.pid, directoryIdentity: "" };
      value.tasks.push(task);
      save(value, windows);
      mkdirSync(directory, { mode: 0o700 });
      task.directoryIdentity = identity(physical(directory, true, windows?.physical.bind(windows)));
      save(value, windows);
      activeTasks.add(id);
    });
    return {
      directory,
      async write(name: string, version: string, produce: (file: FileHandle) => Promise<void>) {
        if (!fileName.test(name) || version.length > 200)
          throw new Error("Invalid computer task file registration.");
        const path = join(directory, name);
        const key = digest(`${id}/${name}`);
        const opened = await serial(true, async (windows) => {
          if (!activeTasks.has(id)) throw new Error("Computer task file session has ended.");
          const value = state(windows);
          const task = value.tasks.find((item) => item.id === id);
          checkParents(directory, windows?.physical.bind(windows));
          if (
            !task ||
            identity(physical(directory, true, windows?.physical.bind(windows))) !==
              task.directoryIdentity ||
            value.records.some((record) => record.key === key)
          )
            throw new Error("Computer task file ownership changed.");
          const file = await open(path, "wx", 0o600);
          try {
            const info = await file.stat({ bigint: true });
            value.records.push({
              ...label,
              key,
              kind: "temporary",
              bytes: 0,
              hash: digest(""),
              stamp: stamp(info),
              version,
              lastUsedAt: time(),
              task: id,
              name,
            });
            save(value, windows);
            return { file, id: identity(info) };
          } catch (error) {
            await file.close();
            throw error;
          }
        });
        try {
          await produce(opened.file);
        } finally {
          await opened.file.close();
          await serial(true, (windows) => {
            const value = state(windows);
            const record = value.records.find((item) => item.key === key);
            const task = value.tasks.find((item) => item.id === id);
            if (
              !record ||
              !task ||
              !activeTasks.has(id) ||
              identity(physical(directory, true, windows?.physical.bind(windows))) !==
                task.directoryIdentity
            )
              throw new Error("Computer task file ownership changed.");
            const info = physical(path, false, windows?.physical.bind(windows));
            if (identity(info) !== opened.id || info.size > BigInt(maxPayload))
              throw new Error("Computer task file ownership changed.");
            const nextStamp = stamp(info);
            const nextHash = digestFile(path, nextStamp);
            if (!nextHash)
              throw new Error("Computer task file changed while recording its digest.");
            record.bytes = Number(info.size);
            record.hash = nextHash;
            record.stamp = nextStamp;
            save(value, windows);
          });
        }
      },
      async finish() {
        await serial(true, (windows) => {
          if (!activeTasks.delete(id)) return;
          const value = state(windows);
          cleanTasks(value, windows, id);
          save(value, windows);
        });
      },
    };
  }

  function writePayload(
    record: Omit<FileRecord, "stamp">,
    bytes: Uint8Array,
    value: State,
    windows?: NativeFiles,
  ) {
    const path = pathOf({ ...record, stamp: "" });
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    value.records.push({
      ...record,
      stamp: stamp(physical(path, false, windows?.physical.bind(windows))),
    });
    save(value, windows);
  }

  function retainDiagnostic(label: Label, bytes: Uint8Array, reason: string) {
    if (
      !validLabel(label) ||
      typeof reason !== "string" ||
      !reason.trim() ||
      reason.length > 300 ||
      bytes.length > maxPayload
    )
      throw new Error("An explicit retention reason and a diagnostic are required.");
    return serial(true, (windows) => {
      const key = digest(randomUUID());
      writePayload(
        {
          ...label,
          key,
          kind: "diagnostic",
          bytes: bytes.length,
          hash: digest(bytes),
          version: "1",
          lastUsedAt: time(),
          retainedReason: reason,
        },
        bytes,
        state(windows),
        windows,
      );
      return key;
    });
  }

  async function withComponent<T>(
    definition: ComputerComponent,
    use: (bytes: Buffer) => Promise<T> | T,
    prewarm = false,
  ) {
    if (
      !validLabel(definition) ||
      !sha256.test(definition.sha256) ||
      !Number.isInteger(definition.bytes) ||
      definition.bytes < 0 ||
      definition.bytes > maxPayload ||
      !definition.version ||
      definition.version.length > 200
    )
      throw new Error("Invalid trusted computer component definition.");
    const family = digest(
      JSON.stringify([definition.application, definition.capability, definition.runtime]),
    );
    const key = digest(
      JSON.stringify([family, definition.version, definition.compatibility, definition.sha256]),
    );
    let referenced = false;
    const data = await serial(true, async (windows) => {
      versions.set(family, key);
      const value = state(windows);
      const current = value.records.find((record) => record.key === key);
      if (
        current &&
        scan(current, value, windows, true).row.protection !== "unknown" &&
        current.hash === definition.sha256
      ) {
        const bytes = readFileSync(pathOf(current));
        if (
          bytes.length === definition.bytes &&
          digest(bytes) === definition.sha256 &&
          stamp(physical(pathOf(current), false, windows?.physical.bind(windows))) === current.stamp
        ) {
          if (!prewarm) {
            current.lastUsedAt = time();
            references.set(key, (references.get(key) ?? 0) + 1);
            current.owners = [
              ...new Set([...(current.owners ?? []).filter(isProcessAlive), process.pid]),
            ];
            referenced = true;
            save(value, windows);
          }
          return bytes;
        }
      }
      const count = value.records.length;
      const fits =
        definition.bytes <= value.policy.budgetMiB * MiB && sweep(value, windows, definition.bytes);
      if (count !== value.records.length) save(value, windows);
      const persist =
        fits && !value.records.some((record) => record.key === key) && !stat(join(root, key));
      if (prewarm && !persist) return;
      const bytes = Buffer.from(await definition.prepare());
      if (bytes.length !== definition.bytes || digest(bytes) !== definition.sha256)
        throw new Error("Prepared computer component does not match its expected digest.");
      if (persist) {
        writePayload(
          {
            application: definition.application,
            purpose: definition.purpose,
            key,
            kind: "component",
            family,
            ...(prewarm ? {} : { owners: [process.pid] }),
            bytes: bytes.length,
            hash: definition.sha256,
            version: definition.version,
            lastUsedAt: time(),
          },
          bytes,
          value,
          windows,
        );
        if (!prewarm) {
          references.set(key, (references.get(key) ?? 0) + 1);
          referenced = true;
        }
      }
      return bytes;
    }).catch((error: unknown) => {
      if (referenced) void releaseReference(key);
      throw error;
    });
    if (!data || prewarm) return;
    try {
      return await use(data);
    } finally {
      if (referenced) await releaseReference(key);
    }
  }

  async function releaseReference(key: string) {
    await serial(true, (windows) => {
      const count = references.get(key) ?? 0;
      if (count > 1) {
        references.set(key, count - 1);
        return;
      }
      references.delete(key);
      const value = state(windows);
      const record = value.records.find((entry) => entry.key === key);
      if (record?.owners?.includes(process.pid)) {
        record.owners = record.owners.filter((pid) => pid !== process.pid && isProcessAlive(pid));
        save(value, windows);
      }
    }).catch((error) => {
      // Keep any durable owner protection if another process has the writer lock.
      console.warn("Could not release computer component storage", error);
    });
  }

  return { manage, maintain, beginTemporary, retainDiagnostic, withComponent };
}

function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const stores = new Map<string, ReturnType<typeof createComputerStorage>>();
export function computerStorage(context: Context) {
  const path = resolve(context.userData);
  const key = process.platform === "win32" ? path.toLowerCase() : path;
  let store = stores.get(key);
  if (!store) {
    store = createComputerStorage(context);
    stores.set(key, store);
  }
  return store;
}
export { createComputerStorage };
