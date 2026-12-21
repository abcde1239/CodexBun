import { payloadTransaction, snapshotPayloadReader } from "./queuePayloads.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { platform } from "node:process";
import type { TurnOptions } from "../../../shared/composer/composerModel.ts";
import { validateFileAttachments } from "../../../shared/composer/attachmentInput.ts";
import { validateImageInputs } from "../../../shared/composer/imageInput.ts";
import type { DurableQueueRow } from "../../../shared/conversation/queueRecovery.ts";

const MAX_ROWS = 32;
const MAX_PAYLOAD_BYTES = 52 * 1024 ** 2;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 96 * 1024;
const MAX_PATH_BYTES = 128 * 1024;
const MAX_ID_BYTES = 1024;
const WINDOWS_RENAME_DELAYS_MS = [1, 2, 4];
const WINDOWS_RENAME_WINDOW_MS = 10;
const renameWait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

type Owner = Pick<DurableQueueRow["origin"], "workspacePath" | "threadId">;
type Change = { action: "edit"; text: string } | { action: "up" | "down" };
type RowWrite = "put" | "insert" | "restore";

export class QueueJournalCommittedError extends Error {
  #result: DurableQueueRow | void;
  readonly durabilityConfirmed: boolean;

  constructor(
    result: DurableQueueRow | void,
    durabilityConfirmed: boolean,
    lockReleaseFailed: boolean,
    errors: unknown[],
  ) {
    const durability = durabilityConfirmed ? "" : "无法确认目录已刷盘。";
    const release = lockReleaseFailed ? "未能释放队列锁；请勿在 CodexBun 运行时手动移除锁。" : "";
    // Filesystem errors may contain local paths. Keep only validated errno codes.
    const codes = errors.flatMap((error) => {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,31}$/u.test(code) ? [code] : [];
    });
    super(`队列日志已替换。${durability}${release}${codes.length ? ` (${codes.join(", ")})` : ""}`);
    this.#result = result;
    this.durabilityConfirmed = durabilityConfirmed;
  }

  takenRow(): DurableQueueRow | undefined {
    return this.#result ?? undefined;
  }
}

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key))
  );
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && Buffer.byteLength(value) <= max;
}

function identifier(value: unknown, max = MAX_ID_BYTES): value is string {
  return boundedString(value, max) && Boolean(value.trim()) && !value.includes("\0");
}

function absoluteWorkspace(value: unknown): value is string {
  return identifier(value, MAX_PATH_BYTES) && isAbsolute(value);
}

function ownerFor(workspacePath: string, threadId: string): Owner {
  if (!absoluteWorkspace(workspacePath) || !identifier(threadId))
    throw new Error("工作区路径或会话标识无效。");
  const canonical = realpathSync.native(workspacePath);
  if (!absoluteWorkspace(canonical) || !statSync(canonical).isDirectory())
    throw new Error("工作区必须是有效的目录。");
  return { workspacePath: canonical, threadId };
}

function messageText(value: unknown, hasAttachments: boolean): string {
  if (!boundedString(value, MAX_TEXT_BYTES) || (!value.trim() && !hasAttachments))
    throw new Error("队列消息须包含文字、图片或文件，且文字不得超过 96 KiB。");
  return value;
}

function decodeRow(value: unknown): DurableQueueRow {
  if (
    !record(value, ["id", "origin", "text", "images", "attachments", "options"]) ||
    !identifier(value.id) ||
    !record(value.origin, ["workspacePath", "threadId", "turnId", "requestId"]) ||
    !absoluteWorkspace(value.origin.workspacePath) ||
    !identifier(value.origin.threadId) ||
    !identifier(value.origin.turnId) ||
    !identifier(value.origin.requestId) ||
    !Array.isArray(value.images)
  ) {
    throw new Error("队列消息格式无效。");
  }
  const { workspacePath, threadId, turnId, requestId } = value.origin;
  let images: string[];
  try {
    images = validateImageInputs(value.images);
  } catch {
    throw new Error("队列图片须为有效的内嵌 PNG 或 JPEG，最多 20 张，每张不超过 1 MiB。");
  }
  const attachments = validateFileAttachments(value.attachments);
  const row: DurableQueueRow = {
    id: value.id,
    origin: { workspacePath, threadId, turnId, requestId },
    text: messageText(value.text, Boolean(images.length || attachments.length)),
    images,
    ...(attachments.length && { attachments }),
  };
  if (value.options !== undefined) {
    if (!record(value.options, ["model", "effort"])) throw new Error("队列消息的模型选项无效。");
    const options: TurnOptions = {};
    for (const key of ["model", "effort"] as const) {
      const option = value.options[key];
      if (option === undefined) continue;
      if (!identifier(option)) throw new Error("队列消息的模型选项无效。");
      options[key] = option;
    }
    row.options = options;
  }
  return row;
}

function readRows(file: string, owner: Owner, payloads = new Set<string>()): DurableQueueRow[] {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (!entry) return [];
  const invalid = () => new Error("队列日志损坏、超出大小限制或不属于当前会话。");
  if (!entry.isFile()) throw invalid();
  const fd = openSync(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_FILE_BYTES) throw invalid();
    // Bound the actual read as well as the stat check; reject truncation or growth.
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length !== stat.size) throw invalid();
    try {
      const data: unknown = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
      );
      if (
        !record(data, ["version", "workspacePath", "threadId", "rows"]) ||
        (data.version !== 1 && data.version !== 2) ||
        data.workspacePath !== owner.workspacePath ||
        data.threadId !== owner.threadId ||
        !Array.isArray(data.rows) ||
        data.rows.length > MAX_ROWS
      ) {
        throw invalid();
      }
      const ids = new Set<string>();
      const readPayload = snapshotPayloadReader(file, MAX_PAYLOAD_BYTES);
      return data.rows.map((value: unknown) => {
        if (
          data.version === 2 &&
          record(value, ["id", "origin", "options", "text", "payloadId"]) &&
          typeof value.payloadId === "string"
        ) {
          const { payloadId, ...row } = value;
          payloads.add(payloadId);
          value = { ...row, ...readPayload(payloadId) };
        }
        const row = decodeRow(value);
        if (
          row.origin.workspacePath !== owner.workspacePath ||
          row.origin.threadId !== owner.threadId ||
          ids.has(row.id)
        ) {
          throw invalid();
        }
        ids.add(row.id);
        return row;
      });
    } catch {
      // Do not include JSON snippets or private payloads in the surfaced error.
      throw invalid();
    }
  } finally {
    closeSync(fd);
  }
}

function syncDirectory(dir: string) {
  // Windows does not expose directory fsync through node:fs. There the commit
  // uses a flushed file and atomic rename, without a directory power-loss guarantee.
  if (platform === "win32") return;
  const fd = openSync(dir, "r");
  withCleanup(
    () => fsyncSync(fd),
    () => closeSync(fd),
  );
}

function replaceJournal(temp: string, file: string) {
  let deadline: number | undefined;
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const delay = WINDOWS_RENAME_DELAYS_MS[attempt];
      if (
        platform !== "win32" ||
        delay === undefined ||
        (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")
      ) {
        throw error;
      }
      const now = performance.now();
      deadline ??= now + WINDOWS_RENAME_WINDOW_MS;
      if (now + delay >= deadline) throw error;
      // Wait without spinning. Only retry the rename of the already-flushed temp file.
      Atomics.wait(renameWait, 0, 0, delay);
      if (performance.now() >= deadline) throw error;
    }
  }
}

function withCleanup<T>(operation: () => T, cleanup: (succeeded: boolean) => void): T {
  let result: T;
  try {
    result = operation();
  } catch (error) {
    try {
      cleanup(false);
    } catch {
      // Cleanup is best effort when an earlier operation already failed.
    }
    throw error;
  }
  cleanup(true);
  return result;
}

function writeRows(file: string, owner: Owner, rows: DurableQueueRow[], previous: Set<string>) {
  if (rows.length > MAX_ROWS) throw new Error("此会话的队列最多保存 32 条消息。");
  const transaction = payloadTransaction(file, previous, MAX_PAYLOAD_BYTES);
  withCleanup(() => {
    const encoded = rows.map(transaction.encode);
    const json = JSON.stringify({
      version: encoded.some((row) => "payloadId" in row) ? 2 : 1,
      ...owner,
      rows: encoded,
    });
    if (Buffer.byteLength(json) > MAX_FILE_BYTES) throw new Error("此会话的队列超过存储上限。");
    const temp = `${file}.${randomUUID()}.tmp`;
    const fd = openSync(temp, "wx", 0o600);
    withCleanup(
      () => {
        withCleanup(
          () => {
            writeFileSync(fd, json);
            fsyncSync(fd);
          },
          () => closeSync(fd),
        );
        replaceJournal(temp, file);
      },
      (replaced) => {
        if (!replaced) rmSync(temp, { force: true });
      },
    );
  }, transaction.finish);
}

// The caller supplies a private journal directory under userData. Recovery is
// passive: only explicit mutations write, and only the caller can send a row.
export function createQueueJournal(dir: string) {
  if (!identifier(dir, MAX_PATH_BYTES)) throw new Error("队列日志目录无效。");
  const root = resolve(dir);

  function fileFor({ workspacePath, threadId }: Owner) {
    const hash = createHash("sha256").update(JSON.stringify([workspacePath, threadId]));
    return join(root, `${hash.digest("hex")}.json`);
  }

  function mutate<T extends DurableQueueRow | void>(
    owner: Owner,
    operation: (rows: DurableQueueRow[], markChanged: () => void) => T,
  ): T {
    const file = fileFor(owner);
    const lock = `${file}.lock`;
    const created = mkdirSync(root, { recursive: true, mode: 0o700 });
    if (created !== undefined && platform !== "win32") {
      // Persist the links for any newly created journal directory and ancestors.
      for (let parent = dirname(root); ; parent = dirname(parent)) {
        syncDirectory(parent);
        if (parent === dirname(created) || parent === dirname(parent)) break;
      }
    }
    try {
      mkdirSync(lock, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // Never guess that a lock is stale: another host may still own it.
      throw new Error("队列日志正在使用；请勿在 CodexBun 运行时手动移除锁。");
    }
    let changed = false;
    const result = withCleanup(
      () => {
        const previous = new Set<string>();
        const rows = readRows(file, owner, previous);
        const value = operation(rows, () => {
          changed = true;
        });
        if (changed) writeRows(file, owner, rows, previous);
        return value;
      },
      (succeeded) => {
        if (!succeeded) rmdirSync(lock);
      },
    );

    // Rename is the commit point. Report later faults with the committed value,
    // and never retry removal of an existing lock whose ownership could have changed.
    const errors: unknown[] = [];
    let lockReleaseFailed = false;
    try {
      rmdirSync(lock);
    } catch (error) {
      if (!changed) throw error;
      lockReleaseFailed = true;
      errors.push(error);
    }
    let durabilityConfirmed = true;
    if (changed) {
      try {
        syncDirectory(root);
      } catch (error) {
        durabilityConfirmed = false;
        errors.push(error);
      }
    }
    if (errors.length)
      throw new QueueJournalCommittedError(result, durabilityConfirmed, lockReleaseFailed, errors);
    return result;
  }

  type RowOperation<T> = (rows: DurableQueueRow[], index: number, markChanged: () => void) => T;

  function withOwnedRow<T extends DurableQueueRow | void>(
    owner: Owner,
    id: string,
    operation: RowOperation<T>,
  ) {
    return mutate(owner, (rows, markChanged) =>
      operation(
        rows,
        rows.findIndex((row) => row.id === id),
        markChanged,
      ),
    );
  }

  function withRow<T extends DurableQueueRow | void>(
    workspacePath: string,
    threadId: string,
    id: string,
    operation: RowOperation<T>,
  ) {
    if (!identifier(id)) throw new Error("队列消息标识无效。");
    return withOwnedRow(ownerFor(workspacePath, threadId), id, operation);
  }

  function writeRow(value: DurableQueueRow, action: RowWrite): void {
    const row = decodeRow(value);
    const owner = ownerFor(row.origin.workspacePath, row.origin.threadId);
    row.origin.workspacePath = owner.workspacePath;
    // The row ID is already validated by decodeRow. Decide whether it exists
    // using the same locked snapshot that will be written.
    withOwnedRow(owner, row.id, (rows, index, markChanged) => {
      if (index < 0) rows.push(row);
      else if (action === "restore") throw new Error("无法恢复队列消息：该标识已存在。");
      else if (action === "insert") throw new Error("排队消息标识已存在。");
      else rows[index] = row;
      markChanged();
    });
  }

  return {
    list(workspacePath: string, threadId: string): DurableQueueRow[] {
      const owner = ownerFor(workspacePath, threadId);
      const file = fileFor(owner);
      const snapshot = lstatSync(file, { throwIfNoEntry: false });
      try {
        return readRows(file, owner);
      } catch (error) {
        // A concurrent commit can retire a payload while an older journal is open.
        const latest = lstatSync(file, { throwIfNoEntry: false });
        if (latest?.ino === snapshot?.ino && latest?.mtimeMs === snapshot?.mtimeMs) throw error;
        return readRows(file, owner);
      }
    },
    put: (value: DurableQueueRow) => writeRow(value, "put"),
    insert: (value: DurableQueueRow) => writeRow(value, "insert"),
    restore: (value: DurableQueueRow) => writeRow(value, "restore"),
    remove(
      workspacePath: string,
      threadId: string,
      id: string,
      matches?: (row: DurableQueueRow) => boolean,
    ): void {
      withRow(workspacePath, threadId, id, (rows, index, markChanged) => {
        const row = rows[index];
        if (!row) return;
        if (matches && !matches(row)) throw new Error("暂停消息已更改，未移除。");
        rows.splice(index, 1);
        markChanged();
      });
    },
    update(workspacePath: string, threadId: string, id: string, change: Change): void {
      withRow(workspacePath, threadId, id, (rows, index, markChanged) => {
        const row = rows[index];
        if (!row) throw new Error("未找到此队列消息。");
        switch (change?.action) {
          case "edit":
            row.text = messageText(
              change.text,
              Boolean(row.images.length || row.attachments?.length),
            );
            break;
          case "up":
          case "down": {
            const next = index + (change.action === "up" ? -1 : 1);
            const neighbor = rows[next];
            if (!neighbor) return;
            rows[index] = neighbor;
            rows[next] = row;
            break;
          }
          default:
            throw new Error("不支持此队列操作。");
        }
        markChanged();
      });
    },
    take(
      workspacePath: string,
      threadId: string,
      id: string,
      matches?: (row: DurableQueueRow) => boolean,
      allowMissing = false,
    ): DurableQueueRow | undefined {
      return withRow(workspacePath, threadId, id, (rows, index, markChanged) => {
        const row = rows[index];
        if (!row && allowMissing) return;
        if (!row || (matches && !matches(row)))
          throw new Error(matches ? "暂停消息已失效，未发送消息。" : "未找到此队列消息。");
        rows.splice(index, 1);
        markChanged();
        return row;
      });
    },
  };
}
