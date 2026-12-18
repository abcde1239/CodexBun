import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createScopedComputer } from "@host/platform/windows/scopedComputer.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "codexbun-window-consent-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const prepared = async () => "verified-driver.exe";
const waitForStop = (signal: AbortSignal) =>
  new Promise<void>((_, reject) =>
    signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
  );

test.skipIf(process.platform !== "win32")(
  "a second workspace sees the same opt-in and can revoke a pending local action",
  async () => {
    const execute = vi.fn(waitForStop);
    const first = createScopedComputer(root, prepared);
    const second = createScopedComputer(root, prepared);
    const signal = new AbortController().signal;
    expect(first.enabled()).toBe(false);
    await expect(first.runTask(signal, execute)).rejects.toThrow(/启用/);
    await first.set({ enabled: true });
    expect(second.enabled()).toBe(true);
    const pending = first.runTask(signal, execute);
    const stopped = expect(pending).rejects.toThrow("cancelled");
    expect(second.activeTask()).toEqual(first.activeTask());
    const queued = second.runTask(signal, execute);
    const queueStopped = expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(second.activeTask()).not.toEqual(first.activeTask());
    await second.set({ enabled: false });
    await Promise.all([stopped, queueStopped]);
    expect(first.enabled()).toBe(false);
    expect(execute).toHaveBeenCalledTimes(1);
  },
);

test.skipIf(process.platform !== "win32")(
  "closing a window aborts its pending computer task and releases the desktop",
  async () => {
    const first = createScopedComputer(root, prepared);
    await first.set({ enabled: true });
    const signal = new AbortController().signal;
    const pending = first.runTask(signal, waitForStop);
    const stopped = expect(pending).rejects.toThrow("cancelled");
    first.close();
    await stopped;
    const second = createScopedComputer(root, prepared);
    const execute = vi.fn(async () => {});
    await second.runTask(signal, execute);
    expect(execute).toHaveBeenCalledOnce();
  },
);

test.skipIf(process.platform !== "win32")(
  "revoking a pending install in another window cannot re-enable computer control",
  async () => {
    const ready = Promise.withResolvers<string>();
    const first = createScopedComputer(root, () => ready.promise);
    const other = createScopedComputer(root, prepared);
    const saving = first.set({ enabled: true });
    const revoked = expect(saving).rejects.toThrow();
    expect(other.enabled()).toBe(false);
    await other.set({ enabled: false });
    ready.resolve("verified-driver.exe");
    await revoked;
    expect(first.enabled()).toBe(false);
  },
);

test.skipIf(process.platform !== "win32")(
  "failed driver verification does not enable computer control",
  async () => {
    const prepare = vi.fn().mockRejectedValue(new Error("offline"));
    const settings = createScopedComputer(root, prepare);
    await expect(settings.set({ enabled: true })).rejects.toThrow("offline");
    expect(settings.enabled()).toBe(false);
    const execute = vi.fn(async () => {});
    await expect(settings.runTask(new AbortController().signal, execute)).rejects.toThrow(/启用/);
    expect(execute).not.toHaveBeenCalled();
  },
);

test.skipIf(process.platform !== "win32")(
  "same-window work is FIFO, different windows overlap, and global input is an exclusive barrier",
  async () => {
    const first = createScopedComputer(root, prepared);
    const second = createScopedComputer(root, prepared);
    await first.set({ enabled: true });
    const signal = new AbortController().signal;
    const release = Promise.withResolvers<void>();
    const releaseOther = Promise.withResolvers<void>();
    const releaseGlobal = Promise.withResolvers<void>();
    const started: string[] = [];
    const work = (name: string, blocked?: Promise<void>) => async () => {
      started.push(name);
      await blocked;
    };
    const a = first.runTask(signal, work("a", release.promise), "7:91");
    const a2 = second.runTask(signal, work("a2"), "7:91");
    const b = second.runTask(signal, work("b", releaseOther.promise), "7:92");
    const global = second.runTask(signal, work("global", releaseGlobal.promise));
    const c = first.runTask(signal, work("c"), "8:93");
    expect(started).toEqual(["a", "b"]);
    release.resolve();
    await Promise.all([a, a2]);
    expect(started).toEqual(["a", "b", "a2"]);
    releaseOther.resolve();
    await b;
    expect(started).toEqual(["a", "b", "a2", "global"]);
    releaseGlobal.resolve();
    await Promise.all([global, c]);
    expect(started).toEqual(["a", "b", "a2", "global", "c"]);
  },
);

test.skipIf(process.platform !== "win32")(
  "closing a queued owner prevents its work and cancelling a running lease does not release it early",
  async () => {
    const first = createScopedComputer(root, prepared);
    const queuedOwner = createScopedComputer(root, prepared);
    const next = createScopedComputer(root, prepared);
    await first.set({ enabled: true });
    const signal = new AbortController().signal;
    const release = Promise.withResolvers<void>();
    const shouldNotStart = vi.fn(async () => {});
    const startsAfterSettlement = vi.fn(async () => {});
    const running = first.runTask(signal, () => release.promise, "7:91");
    const queued = queuedOwner.runTask(signal, shouldNotStart, "7:91");
    const runningStopped = expect(running).rejects.toMatchObject({ name: "AbortError" });
    const queuedStopped = expect(queued).rejects.toMatchObject({ name: "AbortError" });
    const later = next.runTask(signal, startsAfterSettlement, "7:91");
    const active = first.activeTask()!;
    expect(first.stopTask(active)).toBe(true);
    expect(first.stopTask(active)).toBe(false);
    queuedOwner.close();
    await queuedStopped;
    expect(shouldNotStart).not.toHaveBeenCalled();
    expect(startsAfterSettlement).not.toHaveBeenCalled();
    release.resolve();
    await Promise.all([runningStopped, later]);
    expect(startsAfterSettlement).toHaveBeenCalledOnce();
  },
);
