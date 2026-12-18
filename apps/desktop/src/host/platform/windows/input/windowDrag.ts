import type { PenFrame, Pixel, WindowsPen } from "./syntheticPointer.ts";
import { openWindowsPen } from "./windowsPen.ts";

const mouseMessage: Record<PenFrame, number> = {
  down: 0x0201,
  move: 0x0200,
  up: 0x0202,
  cancel: 0x0202,
};

export function windowDragMessage(frame: PenFrame, point: Pixel) {
  const { x, y } = point;
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 0x7fff || y > 0x7fff)
    return;
  return {
    message: mouseMessage[frame],
    buttons: frame === "down" || frame === "move" ? 1 : 0,
    position: (y << 16) | x,
  };
}

type Recipient = Readonly<{ hwnd: number; thread: number; classAtom: number }>;
export interface WindowDragMessages {
  recipient(point: Pixel): Recipient | undefined;
  client(recipient: Recipient, point: Pixel): Pixel | undefined;
  post(recipient: Recipient, message: number, buttons: number, position: number): boolean;
  close(): void;
}

export interface WindowsWindowDrag extends WindowsPen {
  /** Resolve every screen point before enabling any down frame. On later strokes, recheck only. */
  preflight(points: readonly Pixel[]): boolean;
}

export function createWindowDragLock() {
  return {
    target: undefined as Recipient | undefined,
    mapped: new Map<string, Pixel>(),
    sealed: false,
  };
}

export type WindowDragLock = ReturnType<typeof createWindowDragLock>;

/** Keeps one child identity and coordinate mapping until the batch ends. */
export function createWindowDrag(
  pen: WindowsPen,
  messages: WindowDragMessages,
  lock = createWindowDragLock(),
): WindowsWindowDrag {
  let lastClient: Pixel | undefined;
  const key = ({ x, y }: Pixel) => `${x}:${y}`;
  const samePixel = (a: Pixel, b: Pixel) => a.x === b.x && a.y === b.y;
  const sameRecipient = (a: Recipient, b: Recipient) =>
    a.hwnd === b.hwnd && a.thread === b.thread && a.classAtom === b.classAtom;
  function reconcile(point: Pixel) {
    const pixelKey = key(point);
    const expected = lock.mapped.get(pixelKey);
    if (lock.sealed && (!expected || !lock.target)) return;
    const found = messages.recipient(point);
    if (!found || (lock.target && !sameRecipient(lock.target, found))) return;
    const client = messages.client(found, point);
    if (!client || !windowDragMessage("move", client) || (expected && !samePixel(expected, client)))
      return;
    lock.target ??= found;
    if (!expected) lock.mapped.set(pixelKey, client);
    return client;
  }
  return {
    window: () => pen.window(),
    preflight(points) {
      if (points.length === 0) return false;
      const valid = points.every((point) => reconcile(point) !== undefined);
      // A failed initial preflight permanently prohibits contact on this lease.
      if (!valid && !lock.sealed) lock.target = undefined;
      lock.sealed = true;
      return valid;
    },
    hit: (point) => reconcile(point) !== undefined,
    activity: () => pen.activity(),
    start() {
      lock.sealed = true;
      return lock.target !== undefined && !lastClient;
    },
    send(frame, point) {
      const target = lock.target;
      if (!lock.sealed || !target || (frame === "down" ? lastClient : !lastClient)) return false;
      const client = frame === "cancel" ? lastClient : reconcile(point);
      const data = client && windowDragMessage(frame, client);
      if (!data || !messages.post(target, data.message, data.buttons, data.position)) return false;
      lastClient = frame === "down" || frame === "move" ? client : undefined;
      return true;
    },
    close() {
      try {
        messages.close();
      } finally {
        pen.close();
      }
    },
  };
}

export async function openWindowsWindowDrag(
  pid: number,
  windowId: number,
  lock = createWindowDragLock(),
): Promise<WindowsWindowDrag | undefined> {
  const pen = await openWindowsPen(pid, windowId);
  if (!pen) return;
  try {
    const { dlopen, ptr } = await import("bun:ffi");
    const library = dlopen("user32.dll", {
      SetThreadDpiAwarenessContext: { args: ["i64"], returns: "i64" },
      GetWindowDpiAwarenessContext: { args: ["ptr"], returns: "i64" },
      PhysicalToLogicalPointForPerMonitorDPI: { args: ["ptr", "ptr"], returns: "i32" },
      MapWindowPoints: { args: ["ptr", "ptr", "ptr", "u32"], returns: "i32" },
      GetClientRect: { args: ["ptr", "ptr"], returns: "i32" },
      GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
      GetClassLongPtrW: { args: ["ptr", "i32"], returns: "u64" },
      GetAncestor: { args: ["ptr", "u32"], returns: "ptr" },
      IsWindowVisible: { args: ["ptr"], returns: "i32" },
      IsWindowEnabled: { args: ["ptr"], returns: "i32" },
      WindowFromPoint: { args: ["i64"], returns: "ptr" },
      PostMessageW: { args: ["ptr", "u32", "u64", "i64"], returns: "i32" },
    });
    try {
      const kernel32 = dlopen("kernel32.dll", {
        GetLastError: { returns: "u32" },
        SetLastError: { args: ["u32"], returns: "void" },
      });
      const w = library.symbols;
      const point = Buffer.alloc(8);
      const bounds = Buffer.alloc(16);
      const owner = Buffer.alloc(4);
      type Hwnd = NonNullable<ReturnType<typeof w.WindowFromPoint>>;
      const expectedRoot = windowId as Hwnd;
      const asHandle = (value: number) => value as Hwnd;
      const readRecipient = (hwnd: Hwnd): Recipient | undefined => {
        if (!hwnd || w.GetAncestor(hwnd, 2) !== expectedRoot) return;
        const thread = w.GetWindowThreadProcessId(hwnd, ptr(owner));
        if (!thread || owner.readUInt32LE() !== pid) return;
        const classAtom = Number(w.GetClassLongPtrW(hwnd, -32)); // GCW_ATOM
        if (classAtom) return { hwnd: Number(hwnd), thread, classAtom };
      };
      const current = (recipient: Recipient) => {
        const hwnd = asHandle(recipient.hwnd);
        const actual = readRecipient(hwnd);
        if (
          actual &&
          actual.thread === recipient.thread &&
          actual.classAtom === recipient.classAtom
        )
          return hwnd;
      };
      const available = (hwnd: Hwnd) => w.IsWindowVisible(hwnd) && w.IsWindowEnabled(hwnd);
      const hit = (pixel: Pixel): Recipient | undefined => {
        if (!pen.hit(pixel)) return;
        const previous = w.SetThreadDpiAwarenessContext(-4);
        if (!previous) return;
        try {
          const hwnd = w.WindowFromPoint((BigInt(pixel.y) << 32n) | BigInt(pixel.x >>> 0));
          return hwnd && available(hwnd) ? readRecipient(hwnd) : undefined;
        } finally {
          w.SetThreadDpiAwarenessContext(previous);
        }
      };
      return createWindowDrag(
        pen,
        {
          recipient: hit,
          client(recipient, pixel) {
            const hwnd = current(recipient);
            if (!hwnd || !available(hwnd)) return;
            const context = w.GetWindowDpiAwarenessContext(hwnd);
            if (!context) return;
            const previous = w.SetThreadDpiAwarenessContext(context);
            if (!previous) return;
            try {
              point.writeInt32LE(pixel.x, 0);
              point.writeInt32LE(pixel.y, 4);
              if (!w.PhysicalToLogicalPointForPerMonitorDPI(hwnd, ptr(point))) return;
              kernel32.symbols.SetLastError(0);
              if (!w.MapWindowPoints(null, hwnd, ptr(point), 1) && kernel32.symbols.GetLastError())
                return;
              if (!w.GetClientRect(hwnd, ptr(bounds))) return;
              const x = point.readInt32LE(0),
                y = point.readInt32LE(4);
              if (x >= 0 && y >= 0 && x < bounds.readInt32LE(8) && y < bounds.readInt32LE(12))
                return { x, y };
            } finally {
              w.SetThreadDpiAwarenessContext(previous);
            }
          },
          post(recipient, message, buttons, position) {
            const hwnd = current(recipient);
            return Boolean(hwnd && w.PostMessageW(hwnd, message, buttons, position));
          },
          close() {
            try {
              kernel32.close();
            } finally {
              library.close();
            }
          },
        },
        lock,
      );
    } catch (error) {
      library.close();
      throw error;
    }
  } catch {
    pen.close();
    return;
  }
}
