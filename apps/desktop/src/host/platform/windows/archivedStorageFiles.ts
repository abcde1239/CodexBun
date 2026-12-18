import { dirname } from "node:path";

// The Windows product pins the archive marker, index and path components, denies
// concurrent writes to the target, and marks the verified file handle for deletion.
export async function openWindowsArchiveFiles() {
  const { dlopen, ptr } = await import("bun:ffi");
  const dll = dlopen("kernel32.dll", {
    GetFileAttributesW: { args: ["ptr"], returns: "u32" },
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    GetFileInformationByHandle: { args: ["u64", "ptr"], returns: "i32" },
    SetFileInformationByHandle: { args: ["u64", "i32", "ptr", "u32"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  const win = dll.symbols;
  const reparse = 0x400;
  const wide = (path: string) => Buffer.from(path + "\0", "utf16le");
  const unavailable = () => new Error("文件已变更或正在使用。");
  return {
    close: () => dll.close(),
    physical(path: string) {
      const name = wide(path);
      const attributes = win.GetFileAttributesW(ptr(name));
      if (attributes === 0xffffffff || attributes & reparse) throw unavailable();
    },
    remove(path: string, index: string, marker: string, verify: () => void) {
      const handles: bigint[] = [];
      function pin(target: string, dir: boolean, deleting = false) {
        const name = wide(target);
        // FILE_READ_ATTRIBUTES, optional DELETE; OPEN_EXISTING, OPEN_REPARSE_POINT.
        const h = BigInt(
          win.CreateFileW(
            ptr(name),
            0x80 | (deleting ? 0x10000 : 0),
            dir ? 3 : 1,
            null,
            3,
            0x00200000 | (dir ? 0x02000000 : 0),
            null,
          ),
        );
        if (!h || h === 0xffffffffffffffffn) throw unavailable();
        handles.push(h);
        const info = Buffer.alloc(52);
        if (
          !win.GetFileInformationByHandle(h, ptr(info)) ||
          info.readUInt32LE(0) & reparse ||
          Boolean(info.readUInt32LE(0) & 0x10) !== dir ||
          (!dir && info.readUInt32LE(40) !== 1)
        )
          throw unavailable();
        return h;
      }
      try {
        const parents: string[] = [];
        for (let dir = dirname(path); ; dir = dirname(dir)) {
          parents.push(dir);
          if (dirname(dir) === dir) break;
        }
        for (const dir of parents.reverse()) pin(dir, true);
        pin(index, false);
        pin(marker, false);
        const target = pin(path, false, true);
        verify();
        // FileDispositionInfo acts on this kernel handle, never a second pathname lookup.
        const disposition = Buffer.from([1]);
        if (!win.SetFileInformationByHandle(target, 4, ptr(disposition), 1)) throw unavailable();
      } finally {
        for (const handle of handles.reverse()) win.CloseHandle(handle);
      }
    },
  };
}
