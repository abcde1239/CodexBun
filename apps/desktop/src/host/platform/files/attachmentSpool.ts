import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { lstat, mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import {
  chunkBytes,
  isUploadId,
  MAX_FILE_ATTACHMENT_BYTES,
  type AttachmentChunk,
  type AttachmentAck,
  type ComposerFileAttachment,
} from "@shared/composer/attachmentInput.ts";

const invalid = () => Error("附件暂存失败，请重新添加文件。");
async function checkRoot(root: string) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (!(await lstat(root)).isDirectory()) throw invalid();
}
// Only read small queue manifests, never message bodies or encoded images.
async function pinnedUploads(root: string) {
  const dir = join(dirname(root), "queue-journal");
  const pins = new Set<string>();
  const entries = await readdir(dir).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const name of entries) {
    if (!/^[a-f0-9]{64}\.json\.[a-f0-9]{64}\.payload\.pins$/.test(name)) continue;
    const file = join(dir, name);
    const info = await lstat(file);
    if (!info.isFile() || info.size > 1024) throw invalid();
    for (const id of (await readFile(file, "utf8")).split("\n")) if (isUploadId(id)) pins.add(id);
  }
  return pins;
}
async function checkSpace(root: string, size: number) {
  let used = 0;
  let pins: Set<string> | undefined;
  for (const id of await readdir(root)) {
    if (!isUploadId(id)) continue;
    const file = join(root, id);
    const info = await lstat(file).catch(() => undefined);
    if (!info?.isFile()) continue;
    if (Date.now() - info.mtimeMs > 7 * 86400000) {
      pins ??= await pinnedUploads(root);
      if (
        !pins.has(id) &&
        (await unlink(file).then(
          () => true,
          () => false,
        ))
      )
        continue;
    }
    used += info.size;
  }
  if (used + size > 1024 ** 3) throw Error("附件暂存空间不足。");
}
// A window may only append to its own unfinished uploads. Completed files survive queue recovery.
export function createAttachmentWriter(root: string) {
  const completed = new Set<string>();
  const active = new Map<
    string,
    {
      offset: number;
      size: number;
      hash: ReturnType<typeof createHash>;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  async function discard(id: string) {
    const item = active.get(id);
    if (!item) return;
    clearTimeout(item.timer);
    active.delete(id);
    await unlink(join(root, id)).catch(() => {});
  }
  async function append({
    id,
    offset,
    size,
    chunk,
    cancel,
  }: AttachmentChunk): Promise<AttachmentAck> {
    if (cancel && isUploadId(id)) {
      if (completed.has(id) && !(await pinnedUploads(root)).has(id)) {
        completed.delete(id);
        await unlink(join(root, id)).catch(() => {});
      }
      await discard(id);
      return { id, offset: 0 };
    }
    if (
      !Number.isSafeInteger(size) ||
      size <= chunkBytes ||
      size > MAX_FILE_ATTACHMENT_BYTES ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= size ||
      typeof chunk !== "string" ||
      chunk.length > (chunkBytes * 4) / 3
    )
      throw invalid();
    const bytes = Buffer.from(chunk, "base64");
    if (bytes.length !== Math.min(chunkBytes, size - offset) || bytes.toString("base64") !== chunk)
      throw invalid();
    const fresh = id === undefined;
    if (fresh) {
      if (offset || active.size >= 4) throw invalid();
      await checkRoot(root);
      await checkSpace(
        root,
        size + [...active.values()].reduce((n, a) => n + a.size - a.offset, 0),
      );
      const key = randomBytes(16).toString("hex");
      id = key;
      const timer = setTimeout(() => void discard(key), 120000);
      timer.unref?.();
      active.set(key, { offset, size, hash: createHash("sha256"), timer });
    }
    if (!isUploadId(id)) throw invalid();
    const item = active.get(id);
    if (!item || item.offset !== offset || item.size !== size) throw invalid();
    try {
      const path = join(root, id);
      if (!fresh) {
        const info = await lstat(path);
        if (!info.isFile() || info.nlink !== 1 || info.size !== offset) throw invalid();
      }
      const handle = await open(path, fresh ? "wx" : "r+", 0o600);
      try {
        const stat = await handle.stat();
        if (stat.size !== offset || stat.nlink !== 1 || !stat.isFile()) throw invalid();
        if ((await handle.write(bytes, 0, bytes.length, offset)).bytesWritten !== bytes.length)
          throw invalid();
        if (offset + bytes.length === size) await handle.sync();
      } finally {
        await handle.close();
      }
      item.hash.update(bytes);
      item.offset += bytes.length;
      item.timer.refresh?.();
      if (item.offset < size) return { id, offset: item.offset };
      clearTimeout(item.timer);
      active.delete(id);
      if (completed.size >= 512) completed.delete(completed.values().next().value!);
      completed.add(id);
      return { id, offset: size, digest: item.hash.digest("hex") };
    } catch {
      await discard(id);
      throw invalid();
    }
  }
  let tail = Promise.resolve();
  return (input: AttachmentChunk) => {
    const result = tail.then(() => append(input));
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
export async function copyUpload(
  ref: NonNullable<ComposerFileAttachment["upload"]>,
  destination: string,
  root: string,
) {
  if (!isUploadId(ref.id) || ref.size > MAX_FILE_ATTACHMENT_BYTES) throw invalid();
  await checkRoot(root);
  const source = join(root, ref.id);
  const before = await lstat(source);
  if (!before.isFile() || before.size !== ref.size || before.nlink !== 1) throw invalid();
  const input = await open(source, "r");
  try {
    const info = await input.stat();
    if (info.ino !== before.ino || info.dev !== before.dev || info.nlink !== 1 || !info.isFile())
      throw invalid();
    const output = await open(destination, "wx", 0o600);
    try {
      const hash = createHash("sha256");
      let count = 0;
      for await (const bytes of input.createReadStream({
        autoClose: false,
        highWaterMark: chunkBytes,
      })) {
        count += bytes.length;
        if (count > ref.size) throw invalid();
        hash.update(bytes);
        await output.writeFile(bytes);
      }
      if (count !== ref.size || hash.digest("hex") !== ref.digest) throw invalid();
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}
