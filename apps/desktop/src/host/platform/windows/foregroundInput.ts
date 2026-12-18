import { setTimeout as delay } from "node:timers/promises";

const idleMs = 750;
const waitMs = 2_500;
const pollMs = 50;

type InputTicks = readonly [currentTick: number, lastInputTick: number];

export async function observeForegroundIdle(
  signal: AbortSignal,
  read: () => InputTicks | undefined,
  now = () => performance.now(),
  sleep: (ms: number, owner: AbortSignal) => Promise<void> = (ms, owner) =>
    delay(ms, undefined, { signal: owner }),
): Promise<boolean> {
  const deadline = now() + waitMs;
  let previousInput: number | undefined;
  let earliestIdle = -Infinity;
  try {
    while (!signal.aborted && now() < deadline) {
      const ticks = read();
      if (!ticks || signal.aborted) return false;
      const observed = now();
      if (observed >= deadline) return false;
      const [currentTick, lastInputTick] = ticks;
      // DWORD subtraction tolerates rollover; a negative result is ambiguous, so deny.
      const idle = (currentTick - lastInputTick) | 0;
      if (idle < 0) return false;
      // Windows can report an older tick for a new event. Any change resets the quiet period.
      if (previousInput !== undefined && previousInput !== lastInputTick) {
        earliestIdle = observed + idleMs;
      }
      if (idle >= idleMs && observed >= earliestIdle) return true;
      previousInput = lastInputTick;
      await sleep(Math.min(pollMs, deadline - observed), signal);
    }
  } catch {
    return false;
  }
  return false;
}

/** Check for a quiet desktop before attempting to take foreground focus. */
export async function waitForForegroundIdle(signal: AbortSignal): Promise<boolean> {
  if (process.platform !== "win32" || signal.aborted) return false;
  try {
    const { dlopen, ptr } = await import("bun:ffi");
    if (signal.aborted) return false;
    const user = dlopen("user32.dll", {
      GetLastInputInfo: { args: ["ptr"], returns: "i32" },
    });
    try {
      const kernel = dlopen("kernel32.dll", {
        GetTickCount: { args: [], returns: "u32" },
      });
      try {
        const info = Buffer.alloc(8);
        info.writeUInt32LE(info.length);
        const address = ptr(info);
        return await observeForegroundIdle(signal, () => {
          if (!user.symbols.GetLastInputInfo(address)) return;
          return [kernel.symbols.GetTickCount(), info.readUInt32LE(4)];
        });
      } finally {
        kernel.close();
      }
    } finally {
      user.close();
    }
  } catch {
    return false;
  }
}
