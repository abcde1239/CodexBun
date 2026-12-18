import { constants, type BigIntStats } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

export async function petDirectory(root: string, parts: readonly string[]) {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid pet directory");
  }
  if ((await realpath(path)) !== path) throw new Error("Invalid pet directory");
  return path;
}

export function isPetPathPart(value: string) {
  return Boolean(value) && value !== "." && value !== ".." && !/[\\/:\p{Cc}]/u.test(value);
}

export function relativeSpriteParts(name: string) {
  const parts = name.split(/[\\/]/).filter((part) => part && part !== ".");
  if (/^[\\/]/.test(name) || !parts.length || !parts.every(isPetPathPart))
    throw new Error("Invalid spritesheet location");
  return parts;
}

function fileRevision(info: BigIntStats) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

export async function withPetFile<T>(
  path: string,
  fn: (file: FileHandle, size: number, revision: string) => Promise<T>,
) {
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || (await realpath(path)) !== path)
    throw new Error("Invalid pet file");
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const opened = await file.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      (await realpath(path)) !== path ||
      opened.size > BigInt(Number.MAX_SAFE_INTEGER)
    )
      throw new Error("Invalid pet file");
    const revision = fileRevision(opened);
    const value = await fn(file, Number(opened.size), revision);
    const after = await file.stat({ bigint: true });
    if (fileRevision(after) !== revision) throw new Error("Pet file changed");
    return value;
  } finally {
    await file.close();
  }
}

export async function readPetBytes(file: FileHandle, size: number) {
  const bytes = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const result = await file.read(bytes, read, size - read, read);
    if (!result.bytesRead) throw new Error("Incomplete pet file");
    read += result.bytesRead;
  }
  return bytes;
}
