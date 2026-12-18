import { open } from "node:fs/promises";

// Windows file sharing is the lease: the kernel releases it on every process exit,
// including a crash. Existing marker files are harmless; an active old handle still
// prevents this exclusive open, so migration cannot steal a legacy writer's lock.
export async function acquireEnvironmentLock(path: string): Promise<() => Promise<void>> {
  if (process.platform === "win32" && typeof Bun !== "undefined") {
    const { dlopen, ptr } = await import("bun:ffi");
    const kernel = dlopen("kernel32.dll", {
      CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
      CloseHandle: { args: ["u64"], returns: "i32" },
    });
    const name = Buffer.from(path + "\0", "utf16le");
    const handle = kernel.symbols.CreateFileW(ptr(name), 0xc0010000, 0, null, 4, 0x04000000, null);
    if (!handle || BigInt(handle) === 0xffffffffffffffffn) {
      kernel.close();
      throw new Error("环境配置正在其他进程保存，请稍后重试。");
    }
    return async () => {
      kernel.symbols.CloseHandle(handle);
      kernel.close();
    };
  }
  // The Node test/portable path uses a fail-closed marker; Windows product uses
  // the kernel lease above and does not rely on timestamps or guessing PIDs.
  const lock = await open(path, "wx").catch(() => {
    throw new Error("环境配置正在其他窗口保存。");
  });
  return async () => {
    await lock.close();
    const { unlink } = await import("node:fs/promises");
    await unlink(path);
  };
}
