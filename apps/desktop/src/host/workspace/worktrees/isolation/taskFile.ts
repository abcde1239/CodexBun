import { createHash } from "node:crypto";
import { parse, toNamespacedPath } from "node:path";
import { unsafeTask } from "../isolatedTaskCheckout.ts";

export const maxTaskFile = 256 * 1024;
export type FileState = { signature: string; bytes: Buffer };

export function requireCompensationPlatform() {
  if (process.platform !== "win32" || typeof Bun === "undefined")
    throw new Error("Compensable writes require Bun on local Windows NTFS.");
}

// Use OS sharing rules, not a cooperative application lock. The exact handle
// inspected is the handle written; it denies concurrent writes, opens and rename.
// Callers hold validated ancestor handles throughout the operation.
export async function withTaskFile<T>(
  file: string,
  use: (read: () => FileState, write: (expected: string, bytes: Buffer) => FileState) => T,
): Promise<T> {
  requireCompensationPlatform();
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
    GetDriveTypeW: { args: ["ptr"], returns: "u32" },
    GetFileInformationByHandle: { args: ["u64", "ptr"], returns: "i32" },
    GetFileInformationByHandleEx: { args: ["u64", "u32", "ptr", "u32"], returns: "i32" },
    GetVolumeInformationByHandleW: {
      args: ["u64", "ptr", "u32", "ptr", "ptr", "ptr", "ptr", "u32"],
      returns: "i32",
    },
    SetFilePointerEx: { args: ["u64", "i64", "ptr", "u32"], returns: "i32" },
    ReadFile: { args: ["u64", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    WriteFile: { args: ["u64", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    FlushFileBuffers: { args: ["u64"], returns: "i32" },
    SetEndOfFile: { args: ["u64"], returns: "i32" },
    SetFileTime: { args: ["u64", "ptr", "ptr", "ptr"], returns: "i32" },
    GetSystemTimePreciseAsFileTime: { args: ["ptr"], returns: "void" },
  });
  const win = kernel.symbols;
  const name = Buffer.from(toNamespacedPath(file) + "\0", "utf16le");
  const root = Buffer.from(parse(file).root + "\0", "utf16le");
  const info = Buffer.alloc(52),
    basic = Buffer.alloc(40),
    fs = Buffer.alloc(64),
    length = Buffer.alloc(4);
  let handle = 0n;
  function acquire() {
    const value = BigInt(win.CreateFileW(ptr(name), 0xc0000000, 0, null, 3, 0x80200000, null));
    if (!value || value === 0xffffffffffffffffn) throw unsafeTask();
    handle = value;
  }
  function close() {
    if (handle) {
      const old = handle;
      handle = 0n;
      if (!win.CloseHandle(old)) throw unsafeTask();
    }
  }
  function inspect() {
    if (
      !win.GetFileInformationByHandle(handle, ptr(info)) ||
      !win.GetFileInformationByHandleEx(handle, 0, ptr(basic), basic.length) ||
      info.readUInt32LE(0) & 0x5e15 ||
      info.readUInt32LE(32) !== 0 ||
      info.readUInt32LE(40) !== 1 ||
      !win.GetVolumeInformationByHandleW(
        handle,
        null,
        0,
        null,
        null,
        null,
        ptr(fs),
        fs.length / 2,
      ) ||
      fs.toString("utf16le").split("\0")[0] !== "NTFS"
    )
      throw unsafeTask();
    const size = info.readUInt32LE(36);
    if (size > maxTaskFile) throw unsafeTask();
    const id = `${info.readUInt32LE(28)}:${info.readUInt32LE(44)}:${info.readUInt32LE(48)}:${basic.readBigInt64LE(0)}`;
    const mtime = basic.readBigInt64LE(16);
    const ctime = basic.readBigInt64LE(24);
    const bytes = Buffer.alloc(size);
    if (
      !win.SetFilePointerEx(handle, 0n, null, 0) ||
      (size &&
        (!win.ReadFile(handle, ptr(bytes), size, ptr(length), null) ||
          length.readUInt32LE() !== size))
    )
      throw unsafeTask();
    const hash = createHash("sha256").update(bytes).digest("hex");
    return { id, mtime, bytes, signature: `${id}:${mtime}:${ctime}:${hash}` };
  }
  try {
    if (win.GetDriveTypeW(ptr(root)) !== 3) throw unsafeTask();
    acquire();
    return use(inspect, (expected, bytes) => {
      const before = inspect();
      if (before.signature !== expected || bytes.length > maxTaskFile) throw unsafeTask();
      // Same handle: no writers can intervene between the comparison and mutation.
      if (
        !win.SetFilePointerEx(handle, 0n, null, 0) ||
        (bytes.length &&
          (!win.WriteFile(handle, ptr(bytes), bytes.length, ptr(length), null) ||
            length.readUInt32LE() !== bytes.length)) ||
        !win.SetEndOfFile(handle)
      )
        throw unsafeTask();
      const marker = Buffer.alloc(8);
      win.GetSystemTimePreciseAsFileTime(ptr(marker));
      if (before.mtime === marker.readBigInt64LE()) marker.writeBigInt64LE(before.mtime + 1n);
      if (!win.SetFileTime(handle, null, null, ptr(marker)) || !win.FlushFileBuffers(handle))
        throw unsafeTask();
      // Windows may defer timestamps until close. Reopen and check our exact
      // file identity, data and timestamp before returning an attributable receipt.
      close();
      acquire();
      const after = inspect();
      if (
        after.id !== before.id ||
        after.mtime !== marker.readBigInt64LE() ||
        !after.bytes.equals(bytes)
      )
        throw unsafeTask();
      return after;
    });
  } finally {
    try {
      close();
    } finally {
      kernel.close();
    }
  }
}

export async function withTaskIndexLock<T>(path: string, run: () => Promise<T>) {
  requireCompensationPlatform();
  const { dlopen, ptr } = await import("bun:ffi");
  const api = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  const name = Buffer.from(toNamespacedPath(path) + "\0", "utf16le");
  // CREATE_NEW, never adopt or delete a Git writer's existing lock. Windows
  // deletes only our handle's file, including on a crash; the index is read-only.
  const handle = BigInt(
    api.symbols.CreateFileW(ptr(name), 0xc0010000, 0, null, 1, 0x04000000, null),
  );
  try {
    if (!handle || handle === 0xffffffffffffffffn) throw unsafeTask();
    try {
      return await run();
    } finally {
      api.symbols.CloseHandle(handle);
    }
  } finally {
    api.close();
  }
}
