import { basename } from "node:path";

export type VerifiedNativeWindow = {
  instance: string;
  windowClass?: string;
  aumid?: string;
  context: string;
  label: string;
  reusable: boolean;
  geometry?: string;
};

/** Read OS identity without starting the driver or inspecting window contents. */
export async function verifyNativeWindow(
  pid: number,
  windowId: number,
): Promise<VerifiedNativeWindow | undefined> {
  if (
    process.platform !== "win32" ||
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    pid > 0xffffffff ||
    !Number.isSafeInteger(windowId) ||
    windowId <= 0
  )
    return;
  const { dlopen, ptr } = await import("bun:ffi");
  const user = dlopen("user32.dll", {
    GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
    GetClassNameW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
    GetWindowTextW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
    GetWindowRect: { args: ["ptr", "ptr"], returns: "bool" },
    GetDpiForWindow: { args: ["ptr"], returns: "u32" },
  });
  try {
    const kernel = dlopen("kernel32.dll", {
      OpenProcess: { args: ["u32", "bool", "u32"], returns: "ptr" },
      GetApplicationUserModelId: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
      GetProcessTimes: { args: ["ptr", "ptr", "ptr", "ptr", "ptr"], returns: "bool" },
      QueryFullProcessImageNameW: { args: ["ptr", "u32", "ptr", "ptr"], returns: "bool" },
      CloseHandle: { args: ["ptr"], returns: "bool" },
    });
    try {
      const hwnd = windowId as Parameters<typeof user.symbols.GetWindowThreadProcessId>[0];
      const owner = Buffer.alloc(4);
      const thread = user.symbols.GetWindowThreadProcessId(hwnd, ptr(owner));
      if (!thread || owner.readUInt32LE() !== pid) return;
      const processHandle = kernel.symbols.OpenProcess(0x1000, false, pid);
      if (!processHandle) return;
      try {
        const times = Array.from({ length: 4 }, () => Buffer.alloc(8));
        const [created, exited, kernelTime, userTime] = times as [Buffer, Buffer, Buffer, Buffer];
        if (
          !kernel.symbols.GetProcessTimes(
            processHandle,
            ptr(created),
            ptr(exited),
            ptr(kernelTime),
            ptr(userTime),
          ) ||
          !created.readBigUInt64LE() ||
          exited.readBigUInt64LE()
        )
          return;
        const image = Buffer.alloc(32768 * 2);
        const size = Buffer.alloc(4);
        size.writeUInt32LE(32768);
        if (!kernel.symbols.QueryFullProcessImageNameW(processHandle, 0, ptr(image), ptr(size)))
          return;
        const executable = basename(image.toString("utf16le", 0, 2 * size.readUInt32LE()));
        const className = Buffer.alloc(256 * 2);
        const classLength = user.symbols.GetClassNameW(hwnd, ptr(className), 256);
        const title = Buffer.alloc(513 * 2);
        const titleLength = user.symbols.GetWindowTextW(hwnd, ptr(title), 513);
        if (
          !classLength ||
          !executable ||
          user.symbols.GetWindowThreadProcessId(hwnd, ptr(owner)) !== thread ||
          owner.readUInt32LE() !== pid
        )
          return;
        const appId = Buffer.alloc(512 * 2);
        const appIdSize = Buffer.alloc(4);
        appIdSize.writeUInt32LE(512);
        const appIdResult = kernel.symbols.GetApplicationUserModelId(
          processHandle,
          ptr(appIdSize),
          ptr(appId),
        );
        const appIdLength = appIdSize.readUInt32LE();
        const aumid =
          appIdResult === 0 && appIdLength > 1 && appIdLength <= 512
            ? appId.toString("utf16le", 0, (appIdLength - 1) * 2)
            : undefined;
        const context = title.toString("utf16le", 0, titleLength * 2);
        const windowClass = className.toString("utf16le", 0, classLength * 2);
        const bounds = Buffer.alloc(16);
        const dpi = user.symbols.GetDpiForWindow(hwnd);
        const geometry =
          dpi &&
          user.symbols.GetWindowRect(hwnd, ptr(bounds)) &&
          bounds.readInt32LE(8) > bounds.readInt32LE(0) &&
          bounds.readInt32LE(12) > bounds.readInt32LE(4)
            ? JSON.stringify([
                bounds.readInt32LE(0),
                bounds.readInt32LE(4),
                bounds.readInt32LE(8),
                bounds.readInt32LE(12),
                dpi,
              ])
            : undefined;
        if (
          user.symbols.GetWindowThreadProcessId(hwnd, ptr(owner)) !== thread ||
          owner.readUInt32LE() !== pid
        )
          return;
        return {
          windowClass,
          geometry,
          aumid,
          instance: JSON.stringify([
            pid,
            windowId,
            thread,
            created.readBigUInt64LE().toString(),
            windowClass,
            executable,
          ]),
          context,
          label: executable,
          // An ordinary browser's title cannot establish the active site's origin.
          reusable:
            titleLength > 0 &&
            titleLength < 512 &&
            !/^(?:chrome|msedge|firefox|brave|vivaldi|opera|chromium|waterfox|arc|zen|iexplore|safari|browser)\.exe$/iu.test(
              executable,
            ),
        };
      } finally {
        kernel.symbols.CloseHandle(processHandle);
      }
    } finally {
      kernel.close();
    }
  } finally {
    user.close();
  }
}
