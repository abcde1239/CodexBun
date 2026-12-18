import { expect, test, vi } from "vite-plus/test";
import { scheduleWorktreeRecovery } from "@host/workspace/worktrees/worktreeRecoverySchedule.ts";

test("skips overlapping sweeps and drains the in-flight collection after stopping", async () => {
  vi.useFakeTimers();
  const sweeping = Promise.withResolvers<void>();
  const collect = vi.fn(() => sweeping.promise);
  const schedule = scheduleWorktreeRecovery(collect);
  try {
    vi.advanceTimersByTime(59_999);
    expect(collect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(collect).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60 * 60_000);
    expect(collect).toHaveBeenCalledOnce();

    schedule.stop();
    const drained = vi.fn();
    const completion = schedule.drain()?.then(drained);
    expect(completion).toBeDefined();
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();
    sweeping.resolve();
    await completion;
    expect(drained).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60 * 60_000);
    expect(collect).toHaveBeenCalledOnce();
  } finally {
    schedule.stop();
    sweeping.resolve();
    vi.useRealTimers();
  }
});
