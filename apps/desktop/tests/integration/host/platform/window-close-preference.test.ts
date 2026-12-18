import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createWindowClosePreference } from "@host/platform/windowClosePreference";

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("native close confirms once, respects cancellation and explicit reactivation, and persists across hosts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "codexbun-window-"));
  directories.push(directory);
  let answer = Promise.withResolvers<{ response: number }>();
  const dialog = vi.fn(() => answer.promise);
  const close = vi.fn();
  const preference = createWindowClosePreference(directory, dialog);
  preference.request(close);
  expect(close).toHaveBeenCalledTimes(1);
  expect(dialog).not.toHaveBeenCalled();
  preference.set({ enabled: true });
  const restarted = createWindowClosePreference(directory, dialog);
  expect(restarted.read()).toBe(true);
  restarted.request(close);
  restarted.request(close);
  expect(dialog).not.toHaveBeenCalled();
  await nextTurn();
  expect(dialog).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ cancelId: 0, defaultId: 0 }),
  );
  answer.resolve({ response: 0 });
  await nextTurn();
  expect(close).toHaveBeenCalledTimes(1);

  answer = Promise.withResolvers();
  restarted.request(close);
  await nextTurn();
  restarted.cancelPending();
  answer.resolve({ response: 1 });
  await nextTurn();
  expect(close).toHaveBeenCalledTimes(1);
  restarted.request(close);
  await nextTurn();
  expect(close).toHaveBeenCalledTimes(2);
  expect(() => restarted.set({ enabled: "off" } as never)).toThrow();
  restarted.set({ enabled: false });
  expect(preference.read()).toBe(false);
});
