import { afterEach, expect, test, vi } from "vite-plus/test";
import { drainWindowResources } from "@host/app/window/windowShutdown.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a stuck owner cannot strand tray exit, even if it rejects after the deadline", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const service = Promise.withResolvers<void>();
  const persist = vi.fn();
  const quit = vi.fn();
  const done = drainWindowResources({
    mobileService: () => service.promise,
    workspace: persist,
  }).then(quit);
  expect(persist).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(4999);
  expect(quit).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(warn).toHaveBeenCalledWith(expect.stringContaining("timed out"), ["mobileService"]);
  service.reject(new Error("late rejection"));
  await vi.runAllTimersAsync();
  expect(quit).toHaveBeenCalledOnce();
});

test("synchronous and asynchronous cleanup failures do not skip saving or delay shutdown", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const persist = vi.fn();
  const done = drainWindowResources({
    tray: () => {
      throw new Error("tray unavailable");
    },
    browser: () => Promise.reject(new Error("disconnected")),
    workspace: persist,
  });
  expect(persist).toHaveBeenCalledOnce();
  await done;
  expect(warn).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
