import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Pointer } from "bun:ffi";

type NativeWindow = {
  readonly ptr: Pointer | null;
  on(name: string, handler: () => void): void;
};

const WM_SETICON = 0x0080;
const IMAGE_ICON = 1;
const LR_LOADFROMFILE = 0x0010;
const SMTO_ABORTIFHUNG = 0x0002;
const iconMetrics = [
  { slot: 0, width: 49, height: 50 }, // ICON_SMALL, SM_CXSMICON / SM_CYSMICON
  { slot: 1, width: 11, height: 12 }, // ICON_BIG, SM_CXICON / SM_CYICON
];

/** Set the HWND icons independently of the packaged launcher and web favicon. */
export async function setWindowsWindowIcon(window: NativeWindow) {
  const file = join(dirname(process.execPath), "../Resources/app.ico");
  if (!existsSync(file)) return;
  const { dlopen, ptr } = await import("bun:ffi");
  const hwnd = window.ptr;
  if (!hwnd) return;
  const user = dlopen("user32.dll", {
    GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
    GetDpiForWindow: { args: ["ptr"], returns: "u32" },
    GetSystemMetricsForDpi: { args: ["i32", "u32"], returns: "i32" },
    LoadImageW: { args: ["ptr", "ptr", "u32", "i32", "i32", "u32"], returns: "ptr" },
    SendMessageTimeoutW: {
      args: ["ptr", "u32", "u64", "ptr", "u32", "u32", "ptr"],
      returns: "i64",
    },
    DestroyIcon: { args: ["ptr"], returns: "bool" },
    IsWindow: { args: ["ptr"], returns: "bool" },
  });
  const win = user.symbols;
  const owner = Buffer.alloc(4);
  if (!win.GetWindowThreadProcessId(hwnd, ptr(owner)) || owner.readUInt32LE(0) !== process.pid) {
    user.close();
    return;
  }
  const path = Buffer.from(`${file}\0`, "utf16le");
  type Icon = NonNullable<ReturnType<typeof win.LoadImageW>>;
  const icons = new Map<string, Icon>();
  const applied = new Map<number, Icon>();
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function update() {
    scheduled = undefined;
    const dpi = win.GetDpiForWindow(hwnd);
    if (!dpi) return;
    for (const { slot, width, height } of iconMetrics) {
      const cx = win.GetSystemMetricsForDpi(width, dpi);
      const cy = win.GetSystemMetricsForDpi(height, dpi);
      if (cx <= 0 || cy <= 0) continue;
      const key = `${cx}x${cy}`;
      let icon = icons.get(key);
      if (!icon) {
        const loaded = win.LoadImageW(null, ptr(path), IMAGE_ICON, cx, cy, LR_LOADFROMFILE);
        if (!loaded) continue;
        icon = loaded;
        icons.set(key, icon);
      }
      if (applied.get(slot) === icon) continue;
      // The SDK owns the HWND on its UI thread. Bound delivery and keep all loaded handles
      // alive until HWND destruction (including one whose delivery might have timed out).
      if (win.SendMessageTimeoutW(hwnd, WM_SETICON, slot, icon, SMTO_ABORTIFHUNG, 100, null))
        applied.set(slot, icon);
    }
  }

  function schedule() {
    // Native move/resize events also follow a per-monitor DPI change. Read the
    // actual HWND DPI when the event has returned, not a renderer scale factor.
    if (!closed && scheduled === undefined) scheduled = setTimeout(update, 0);
  }

  function releaseWhenDestroyed() {
    // Electrobun may emit close just before DefWindowProc destroys the HWND.
    if (win.IsWindow(hwnd)) {
      setTimeout(releaseWhenDestroyed, 25).unref();
      return;
    }
    for (const icon of icons.values()) win.DestroyIcon(icon);
    user.close();
  }

  window.on("move", schedule);
  window.on("resize", schedule);
  window.on("close", () => {
    closed = true;
    clearTimeout(scheduled);
    releaseWhenDestroyed();
  });
  schedule();
}
