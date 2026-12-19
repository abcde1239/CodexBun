import { expect, it, vi } from "vite-plus/test";
import { refreshWhileVisible } from "../../src/shared/refreshWhileVisible.ts";

it("waits for a pending read, skips hidden work, backs off on failure and stops on navigation", async () => {
  vi.useFakeTimers();
  try {
    const pending = Promise.withResolvers<void>();
    const read = vi
      .fn<(initial: boolean) => Promise<void>>()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValue(undefined);
    let idle = false;
    const stop = refreshWhileVisible(read, 30000, () => idle);
    await vi.advanceTimersByTimeAsync(90000);
    expect(read.mock.calls).toEqual([[true]]);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).toHaveBeenCalledOnce();
    idle = true;
    await vi.advanceTimersByTimeAsync(30000);
    expect(read.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(59999);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(3);
    stop();
    await vi.advanceTimersByTimeAsync(120000);
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});
