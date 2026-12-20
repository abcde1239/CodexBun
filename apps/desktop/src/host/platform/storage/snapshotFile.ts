import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

/** Read at most one byte beyond the limit to detect growth after the initial stat. */
export function readBoundedUtf8(file: string, maxBytes: number): string | undefined {
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1 || entry.size > maxBytes) return;
  const fd = openSync(file, "r");
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino) return;
    const buffer = Buffer.alloc(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (!count) return buffer.toString("utf8", 0, offset);
      offset += count;
    }
  } finally {
    closeSync(fd);
  }
}

/** Publish a private sibling file by renaming it over the previous snapshot. */
export function replaceUtf8Atomically(
  file: string,
  data: string,
  options?: { createParent: true },
): void {
  if (options?.createParent) mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, data);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Keep the replacement error if temporary-file cleanup fails too.
    }
    throw error;
  }
}
