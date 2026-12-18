import type { Pixel, PixelRect, PenFrame, WindowsPen } from "./syntheticPointer";

const ptPen = 3;
const perMonitorV2 = -4;
const contactFlags = 0x0006;
const flag: Record<PenFrame, number> = {
  down: 0x00010000 | contactFlags,
  move: 0x00020000 | contactFlags,
  up: 0x00040000,
  cancel: 0x00048000,
};

function rect(left: number, top: number, right: number, bottom: number): PixelRect | undefined {
  const width = right - left;
  const height = bottom - top;
  if (width > 0 && width <= 0x7fffffff && height > 0 && height <= 0x7fffffff)
    return { x: left, y: top, width, height };
}

export function captureRect(outer: PixelRect, dwm: PixelRect | undefined): PixelRect {
  // Match cua-driver 0.73.7 capture.rs FrameGeometry::cropped, including the 1px inset.
  if (!dwm) return outer;
  const { x, y, width, height } = dwm;
  const crop = rect(x + 1, y + 1, x + width - 1, y + height - 1);
  return crop &&
    crop.x >= outer.x &&
    crop.y >= outer.y &&
    crop.x + crop.width <= outer.x + outer.width &&
    crop.y + crop.height <= outer.y + outer.height
    ? crop
    : outer;
}

/** WinUser.h: 64-bit POINTER_TYPE_INFO, whose largest union member is POINTER_TOUCH_INFO. */
export function writePenFrame(data: Buffer, frame: PenFrame, point: Pixel, origin: Pixel) {
  data.fill(0);
  data.writeUInt32LE(ptPen, 0); // type
  data.writeUInt32LE(ptPen, 8); // penInfo.pointerInfo.pointerType
  data.writeUInt32LE(flag[frame], 20);
  // Win32 inject coordinates use virtual screen origin; hit testing uses screen coordinates.
  data.writeInt32LE(point.x - origin.x, 40);
  data.writeInt32LE(point.y - origin.y, 44);
  data.writeUInt32LE(1, 108); // penMask: pressure
  data.writeUInt32LE(frame === "down" || frame === "move" ? 512 : 0, 112);
}

export async function openWindowsPen(
  pid: number,
  windowId: number,
): Promise<WindowsPen | undefined> {
  if (process.platform !== "win32" || (process.arch !== "x64" && process.arch !== "arm64")) return;
  const { dlopen, ptr } = await import("bun:ffi");
  const user = dlopen("user32.dll", {
    SetThreadDpiAwarenessContext: { args: ["i64"], returns: "i64" },
    GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
    IsWindowVisible: { args: ["ptr"], returns: "i32" },
    IsWindowEnabled: { args: ["ptr"], returns: "i32" },
    IsIconic: { args: ["ptr"], returns: "i32" },
    GetAncestor: { args: ["ptr", "u32"], returns: "ptr" },
    GetWindowRect: { args: ["ptr", "ptr"], returns: "i32" },
    GetClientRect: { args: ["ptr", "ptr"], returns: "i32" },
    ClientToScreen: { args: ["ptr", "ptr"], returns: "i32" },
    GetDpiForWindow: { args: ["ptr"], returns: "u32" },
    GetSystemMetrics: { args: ["i32"], returns: "i32" },
    GetForegroundWindow: { args: [], returns: "ptr" },
    GetCursorPos: { args: ["ptr"], returns: "i32" },
    GetLastInputInfo: { args: ["ptr"], returns: "i32" },
    GetAsyncKeyState: { args: ["i32"], returns: "i16" },
    WindowFromPoint: { args: ["i64"], returns: "ptr" },
    CreateSyntheticPointerDevice: { args: ["u32", "u32", "u32"], returns: "ptr" },
    InjectSyntheticPointerInput: { args: ["ptr", "ptr", "u32"], returns: "i32" },
    DestroySyntheticPointerDevice: { args: ["ptr"], returns: "void" },
  });
  try {
    const dwm = dlopen("dwmapi.dll", {
      DwmGetWindowAttribute: { args: ["ptr", "u32", "ptr", "u32"], returns: "i32" },
    });
    try {
      const kernel = dlopen("kernel32.dll", {
        GetTickCount: { args: [], returns: "u32" },
        OpenProcess: { args: ["u32", "bool", "u32"], returns: "ptr" },
        WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
        CloseHandle: { args: ["ptr"], returns: "i32" },
      });
      const win = user.symbols;
      const hwnd = windowId as Parameters<typeof win.IsIconic>[0];
      const owner = Buffer.alloc(4);
      const bounds = Buffer.alloc(16);
      const top = Buffer.alloc(8);
      const bottom = Buffer.alloc(8);
      const input = Buffer.alloc(8);
      input.writeUInt32LE(8);
      const cursor = Buffer.alloc(8);
      const data = Buffer.alloc(152);
      let origin: Pixel | undefined;
      let device: ReturnType<typeof win.CreateSyntheticPointerDevice> = null;
      const handle = kernel.symbols.OpenProcess(0x100000, false, pid); // SYNCHRONIZE
      if (!handle) {
        kernel.close();
        dwm.close();
        user.close();
        return;
      }

      function physical<T>(work: () => T): T | undefined {
        // The override is confined to each synchronous Win32 sample, never across an await.
        const previous = win.SetThreadDpiAwarenessContext(perMonitorV2);
        if (!previous) return;
        try {
          return work();
        } finally {
          win.SetThreadDpiAwarenessContext(previous);
        }
      }

      function readRect() {
        return rect(
          ...([0, 4, 8, 12].map((offset) => bounds.readInt32LE(offset)) as [
            number,
            number,
            number,
            number,
          ]),
        );
      }

      return {
        window() {
          return physical(() => {
            if (kernel.symbols.WaitForSingleObject(handle, 0) !== 258) return;
            const thread = win.GetWindowThreadProcessId(hwnd, ptr(owner));
            if (
              !thread ||
              owner.readUInt32LE() !== pid ||
              win.GetAncestor(hwnd, 2) !== hwnd ||
              !win.IsWindowVisible(hwnd) ||
              !win.IsWindowEnabled(hwnd) ||
              win.IsIconic(hwnd)
            )
              return;
            // Cloaked windows cannot receive this coordinate-routed input.
            if (
              dwm.symbols.DwmGetWindowAttribute(hwnd, 14, ptr(owner), 4) !== 0 ||
              owner.readUInt32LE()
            )
              return;
            if (!win.GetWindowRect(hwnd, ptr(bounds))) return;
            const outer = readRect();
            if (!outer) return;
            const dwmBounds =
              dwm.symbols.DwmGetWindowAttribute(hwnd, 9, ptr(bounds), 16) === 0
                ? readRect()
                : undefined;
            if (!win.GetClientRect(hwnd, ptr(bounds))) return;
            bounds.copy(top, 0, 0, 8);
            bounds.copy(bottom, 0, 8, 16);
            if (!win.ClientToScreen(hwnd, ptr(top)) || !win.ClientToScreen(hwnd, ptr(bottom)))
              return;
            const client = rect(
              top.readInt32LE(0),
              top.readInt32LE(4),
              bottom.readInt32LE(0),
              bottom.readInt32LE(4),
            );
            const dpi = win.GetDpiForWindow(hwnd);
            const desktop = {
              x: win.GetSystemMetrics(76),
              y: win.GetSystemMetrics(77),
              width: win.GetSystemMetrics(78),
              height: win.GetSystemMetrics(79),
            };
            if (
              !client ||
              !dpi ||
              desktop.width <= 0 ||
              desktop.height <= 0 ||
              win.GetWindowThreadProcessId(hwnd, ptr(owner)) !== thread ||
              owner.readUInt32LE() !== pid
            )
              return;
            return {
              geometry: {
                thread,
                dpi,
                client,
                outer,
                desktop,
                capture: captureRect(outer, dwmBounds),
              },
              foreground: Number(win.GetForegroundWindow()),
            };
          });
        },
        hit(point) {
          return (
            physical(() => {
              const packed = (BigInt(point.y) << 32n) | BigInt(point.x >>> 0);
              const under = win.WindowFromPoint(packed);
              return Boolean(
                under &&
                win.GetAncestor(under, 2) === hwnd &&
                win.GetWindowThreadProcessId(under, ptr(owner)) &&
                owner.readUInt32LE() === pid,
              );
            }) ?? false
          );
        },
        activity() {
          return physical(() => {
            if (!win.GetCursorPos(ptr(cursor)) || !win.GetLastInputInfo(ptr(input))) return;
            const tick = input.readUInt32LE(4);
            const nowTick = kernel.symbols.GetTickCount();
            // A previously held mouse button or modifier must not affect the stroke.
            const keys = [1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x5b, 0x5c];
            return {
              x: cursor.readInt32LE(0),
              y: cursor.readInt32LE(4),
              tick,
              nowTick,
              blocked: keys.some((key) => (win.GetAsyncKeyState(key) & 0x8000) !== 0),
            };
          });
        },
        start() {
          return (
            physical(() => {
              origin = { x: win.GetSystemMetrics(76), y: win.GetSystemMetrics(77) };
              device = win.CreateSyntheticPointerDevice(ptPen, 1, 3); // POINTER_FEEDBACK_NONE
              return Boolean(device);
            }) ?? false
          );
        },
        send(frame, point) {
          return (
            physical(() => {
              if (!device || !origin) return false;
              writePenFrame(data, frame, point, origin);
              return win.InjectSyntheticPointerInput(device, ptr(data), 1) !== 0;
            }) ?? false
          );
        },
        close() {
          try {
            if (device) win.DestroySyntheticPointerDevice(device);
          } finally {
            kernel.symbols.CloseHandle(handle);
            kernel.close();
            dwm.close();
            user.close();
          }
        },
      };
    } catch (error) {
      dwm.close();
      throw error;
    }
  } catch (error) {
    user.close();
    throw error;
  }
}
