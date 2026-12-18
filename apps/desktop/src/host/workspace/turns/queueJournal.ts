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
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_BYTES = 64 * 1024;
const MAX_PATH_BYTES = 128 * 1024;
const MAX_ID_BYTES = 1024;

type Owner = Pick<DurableQueueRow["origin"], "workspacePath" | "threadId">;
type Change = { action: "edit"; text: string } | { action: "up" | "down" };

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
    throw new Error("队列消息须包含文字、图片或文件，且文字不得超过 64 KiB。");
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
    throw new Error("队列图片须为有效的内嵌 PNG 或 JPEG，最多两张，每张不超过 512 KiB。");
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

function readRows(file: string, owner: Owner): DurableQueueRow[] {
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
        data.version !== 1 ||
        data.workspacePath !== owner.workspacePath ||
        data.threadId !== owner.threadId ||
        !Array.isArray(data.rows) ||
        data.rows.length > MAX_ROWS
      ) {
        throw invalid();
      }
      const ids = new Set<string>();
      return data.rows.map((value: unknown) => {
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
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function writeRows(file: string, owner: Owner, rows: DurableQueueRow[]) {
  if (rows.length > MAX_ROWS) throw new Error("此会话的队列最多保存 32 条消息。");
  const json = JSON.stringify({ version: 1, ...owner, rows });
  if (Buffer.byteLength(json) > MAX_FILE_BYTES) throw new Error("此会话的队列超过存储上限。");
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, json);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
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

  function mutate<T>(
    owner: Owner,
    operation: (rows: DurableQueueRow[], commit: () => void) => T,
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
      throw new Error(
        `队列日志正在使用；若持续无法写入，请关闭所有 CodexBun 进程后再清理锁目录：${lock}`,
      );
    }
    let committed = false;
    try {
      const rows = readRows(file, owner);
      return operation(rows, () => {
        writeRows(file, owner, rows);
        committed = true;
      });
    } finally {
      rmdirSync(lock);
      if (committed) syncDirectory(root);
    }
  }

  function withRow<T>(
    workspacePath: string,
    threadId: string,
    id: string,
    operation: (rows: DurableQueueRow[], index: number, commit: () => void) => T,
  ) {
    if (!identifier(id)) throw new Error("队列消息标识无效。");
    return mutate(ownerFor(workspacePath, threadId), (rows, commit) =>
      operation(
        rows,
        rows.findIndex((row) => row.id === id),
        commit,
      ),
    );
  }

  return {
    list(workspacePath: string, threadId: string): DurableQueueRow[] {
      const owner = ownerFor(workspacePath, threadId);
      return readRows(fileFor(owner), owner);
    },
    put(value: DurableQueueRow): void {
      const row = decodeRow(value);
      const owner = ownerFor(row.origin.workspacePath, row.origin.threadId);
      row.origin.workspacePath = owner.workspacePath;
      withRow(owner.workspacePath, owner.threadId, row.id, (rows, index, commit) => {
        if (index < 0) rows.push(row);
        else rows[index] = row;
        commit();
      });
    },
    remove(workspacePath: string, threadId: string, id: string): void {
      withRow(workspacePath, threadId, id, (rows, index, commit) => {
        if (index < 0) return;
        rows.splice(index, 1);
        commit();
      });
    },
    update(workspacePath: string, threadId: string, id: string, change: Change): void {
      withRow(workspacePath, threadId, id, (rows, index, commit) => {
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
        commit();
      });
    },
    take(workspacePath: string, threadId: string, id: string): DurableQueueRow {
      return withRow(workspacePath, threadId, id, (rows, index, commit) => {
        const row = rows[index];
        if (!row) throw new Error("未找到此队列消息。");
        rows.splice(index, 1);
        commit();
        return row;
      });
    },
  };
}
