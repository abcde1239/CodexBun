import { toNamespacedPath } from "node:path";

// ReplaceFileW preserves the destination DACL and attributes. Use a sibling backup
// so the original stays recoverable if Windows reports a partial replacement.
export async function prepareWindowsProjectReplacement() {
  const { dlopen, ptr } = await import("bun:ffi");
  const api = dlopen("kernel32.dll", {
    ReplaceFileW: { args: ["ptr", "ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
  });
  const security = dlopen("advapi32.dll", {
    GetFileSecurityW: { args: ["ptr", "u32", "ptr", "u32", "ptr"], returns: "i32" },
    SetFileSecurityW: { args: ["ptr", "u32", "ptr"], returns: "i32" },
  });
  const wide = (path: string) => Buffer.from(toNamespacedPath(path) + "\0", "utf16le");
  return {
    close() {
      security.close();
      api.close();
    },
    protectStage(target: string, staged: string) {
      const source = wide(target),
        destination = wide(staged);
      const size = Buffer.alloc(4);
      const dacl = 4;
      security.symbols.GetFileSecurityW(ptr(source), dacl, null, 0, ptr(size));
      const length = size.readUInt32LE();
      if (length === 0 || length > 65_536) return false;
      const descriptor = Buffer.alloc(length);
      return (
        !!security.symbols.GetFileSecurityW(
          ptr(source),
          dacl,
          ptr(descriptor),
          length,
          ptr(size),
        ) &&
        !!security.symbols.SetFileSecurityW(ptr(destination), 0x80000000 + dacl, ptr(descriptor))
      );
    },
    replace(target: string, staged: string, backup: string) {
      const destination = wide(target),
        source = wide(staged),
        original = wide(backup);
      return !!api.symbols.ReplaceFileW(
        ptr(destination),
        ptr(source),
        ptr(original),
        0,
        null,
        null,
      );
    },
  };
}
