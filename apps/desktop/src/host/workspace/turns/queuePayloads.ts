import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";

// Only the journal owner and a content digest determine the local path. No paths
// or capabilities from the renderer or the serialized row are accepted here.
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const pathFor = (journal: string, id: string) => `${journal}.${id}.payload`;
function readPayload(journal: string, id: string, limit: number) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error();
  const file = pathFor(journal, id);
  const before = lstatSync(file);
  if (!before.isFile() || before.nlink !== 1) throw Error();
  const fd = openSync(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.ino !== before.ino ||
      info.dev !== before.dev ||
      info.nlink !== 1 ||
      info.size > limit
    )
      throw Error();
    const bytes = Buffer.alloc(info.size);
    let n = 0;
    while (n < bytes.length) {
      const read = readSync(fd, bytes, n, bytes.length - n, null);
      if (!read) throw Error();
      n += read;
    }
    if (digest(bytes) !== id) throw Error();
    const data: unknown = JSON.parse(bytes.toString());
    if (
      !data ||
      typeof data !== "object" ||
      !("images" in data) ||
      Object.keys(data).some((key) => key !== "images" && key !== "attachments")
    )
      throw Error();
    return { data, size: info.size };
  } finally {
    closeSync(fd);
  }
}
// Cache verified bytes only within this snapshot. Charge every logical row so
// repeated references cannot expand the recovery RPC beyond its existing budget.
export function snapshotPayloadReader(journal: string, limit: number) {
  const seen = new Map<string, ReturnType<typeof readPayload>>();
  let remaining = limit;
  return (id: string) => {
    const item = seen.get(id) ?? readPayload(journal, id, remaining);
    remaining -= item.size;
    if (remaining < 0) throw Error();
    seen.set(id, item);
    return item.data;
  };
}
export function payloadTransaction(journal: string, previous: Set<string>, limit: number) {
  const created = new Set<string>(),
    live = new Set<string>();
  let remaining = limit;
  return {
    encode(this: void, row: DurableQueueRow) {
      if (!row.images.length && !row.attachments?.length) return row;
      const { images, attachments, ...meta } = row;
      const bytes = Buffer.from(JSON.stringify({ images, attachments }));
      remaining -= bytes.length;
      if (remaining < 0) throw Error("此会话的队列超过存储上限。");
      const id = digest(bytes);
      const file = pathFor(journal, id);
      if (!live.has(id) && !previous.has(id)) {
        if (lstatSync(file, { throwIfNoEntry: false })) readPayload(journal, id, bytes.length);
        else {
          const fd = openSync(file, "wx", 0o600);
          created.add(id);
          try {
            writeFileSync(fd, bytes);
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
      }
      if (created.has(id) && !live.has(id)) {
        const pins = attachments?.flatMap((file) => (file.upload ? [file.upload.id] : [])) ?? [];
        if (pins.length)
          writeFileSync(file + ".pins", pins.join("\n"), { mode: 0o600, flag: "wx" });
      }
      live.add(id);
      return { ...meta, payloadId: id };
    },
    finish(this: void, committed: boolean) {
      for (const id of committed ? previous : created) {
        if (committed && live.has(id)) continue;
        try {
          unlinkSync(pathFor(journal, id));
          unlinkSync(pathFor(journal, id) + ".pins");
        } catch {
          /* A retained orphan must not turn a committed send into a retry. */
        }
      }
    },
  };
}
