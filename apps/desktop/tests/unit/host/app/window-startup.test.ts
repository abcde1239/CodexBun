import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { startWindowStartup } from "@host/app/window/windowStartup.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fixture(confirmRetry = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)) {
  const show = vi.fn();
  const reload = vi.fn();
  const quit = vi.fn();
  const startup = startWindowStartup({ show, reload, quit, confirmRetry });
  return { startup, show, reload, quit, confirmRetry };
}

it("keeps the window hidden until the renderer is ready and reveals it once", async () => {
  const { startup, show, confirmRetry } = fixture();
  expect(startup.canRestore()).toBe(false);
  expect(show).not.toHaveBeenCalled();
  startup.ready(0);
  startup.ready(0);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(show).toHaveBeenCalledTimes(1);
  expect(startup.canRestore()).toBe(true);
  expect(confirmRetry).not.toHaveBeenCalled();
});

it("offers a retry, reloads once and ignores readiness from the previous load", async () => {
  const { startup, show, reload, confirmRetry } = fixture();
  await vi.advanceTimersByTimeAsync(8_000);
  expect(confirmRetry).toHaveBeenCalledOnce();
  expect(reload).toHaveBeenCalledExactlyOnceWith(1);
  startup.ready(0);
  expect(show).not.toHaveBeenCalled();
  expect(startup.canRestore()).toBe(false);
  startup.ready(1);
  expect(show).toHaveBeenCalledOnce();
});

it("uses a renderer that becomes ready while the retry dialog is open", async () => {
  const decision = Promise.withResolvers<boolean>();
  const { startup, reload, show } = fixture(vi.fn(() => decision.promise));
  await vi.advanceTimersByTimeAsync(8_000);
  startup.ready(0);
  expect(show).not.toHaveBeenCalled();
  expect(startup.canRestore()).toBe(false);
  decision.resolve(true);
  await Promise.resolve();
  expect(reload).not.toHaveBeenCalled();
  expect(show).toHaveBeenCalledOnce();
});

it.each([
  { scenario: "quits on cancel", shutdown: false },
  { scenario: "ignores an outstanding dialog response after shutdown", shutdown: true },
] as const)("$scenario and ignores later readiness", async ({ shutdown }) => {
  const decision = Promise.withResolvers<boolean>();
  const { startup, reload, quit, show } = fixture(vi.fn(() => decision.promise));
  await vi.advanceTimersByTimeAsync(8_000);
  if (shutdown) startup.close();
  decision.resolve(shutdown);
  await vi.advanceTimersByTimeAsync(0);
  startup.ready(0);
  await vi.advanceTimersByTimeAsync(8_000);
  expect(quit).toHaveBeenCalledTimes(shutdown ? 0 : 1);
  expect(reload).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
});
