import { createHash } from "node:crypto";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from "node:fs";
import { dirname, relative } from "node:path";

type PhysicalCheck = (path: string) => void;
export const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
export const identity = (info: BigIntStats) => [info.dev, info.ino, info.birthtimeNs].join(":");
export const stamp = (info: BigIntStats) =>
  [identity(info), info.size, info.ctimeNs, info.mtimeNs].join(":");

export function physical(path: string, directory: boolean, check?: PhysicalCheck) {
  check?.(path);
  const info = stat(path);
  if (
    !info ||
    !info.ino ||
    (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1n) ||
    relative(path, realpathSync.native(path)) !== ""
  ) {
    throw new Error("电脑操控存储位置已变化。");
  }
  return info;
}

export function checkParents(path: string, check?: PhysicalCheck) {
  const parents: string[] = [];
  for (let current = path; ; current = dirname(current)) {
    parents.push(current);
    if (dirname(current) === current) break;
  }
  return parents
    .reverse()
    .map((current) => identity(physical(current, true, check)))
    .join("/");
}

export const digest = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

export function digestFile(path: string, expected: string) {
  const file = openSync(path, "r");
  try {
    if (stamp(fstatSync(file, { bigint: true })) !== expected) return;
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const count = readSync(file, buffer);
      if (!count) break;
      hash.update(buffer.subarray(0, count));
    }
    if (stamp(fstatSync(file, { bigint: true })) !== expected) return;
    return hash.digest("hex");
  } finally {
    closeSync(file);
  }
}
