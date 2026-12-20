import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { createCliUpdater } from "@host/codex/runtime/cliUpdater.ts";
import * as registry from "@host/codex/runtime/cliUpdaterPackage.ts";

vi.mock("@host/codex/runtime/cliUpdaterPackage.ts", async (original) => ({
  ...(await original<typeof import("@host/codex/runtime/cliUpdaterPackage.ts")>()),
  latestVersion: vi.fn(),
  pathVersion: vi.fn(),
  stageRelease: vi.fn(),
}));

let root: string;
async function fixture(version: string, stage: string) {
  const native = join(stage, "native");
  await mkdir(join(native, "bin"), { recursive: true });
  await writeFile(join(native, "bin", "codex.exe"), version);
  await writeFile(join(native, "companion.dll"), version);
  return native;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "codexbun-updater-"));
  vi.mocked(registry.latestVersion).mockResolvedValue("0.10.1");
  vi.mocked(registry.pathVersion).mockResolvedValue(null);
  vi.mocked(registry.stageRelease).mockImplementation(fixture);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.resetAllMocks();
  await rm(root, { recursive: true, force: true });
});

test("idle until opted in, manual install keeps automatic checks off and survives restart", async () => {
  const notify = vi.fn();
  const updater = createCliUpdater(root, notify);
  expect(await updater.check(false)).toEqual({
    enabled: false,
    checkedAt: null,
    version: null,
    error: null,
    phase: "idle",
  });
  expect(registry.latestVersion).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  vi.mocked(registry.pathVersion).mockResolvedValueOnce("0.9.0");
  const result = await updater.check(true);
  expect(notify.mock.calls).toEqual([[{ phase: "updating", version: "0.10.1" }], [null]]);
  expect(result).toMatchObject({ enabled: false, version: "0.10.1", phase: "idle" });
  const restarted = createCliUpdater(root);
  expect(restarted.read()).toEqual(result);
  expect(restarted.activeBinary()).toBe(updater.activeBinary());
  await restarted.setEnabled(true);
  await restarted.check(false);
  expect(registry.latestVersion).toHaveBeenCalledTimes(1);
  await restarted.setEnabled(false);
  expect(restarted.activeBinary()).toBeTruthy();
});

test("concurrent windows share the pending download and retain every file of the previous release", async () => {
  const first = createCliUpdater(root);
  const second = createCliUpdater(root);
  await first.check(true);
  const previous = first.activeBinary()!;
  const gate = Promise.withResolvers<string>();
  vi.mocked(registry.latestVersion).mockReturnValueOnce(gate.promise);
  const upgrade = first.check(true);
  expect(second.check(true)).toBe(upgrade);
  expect(second.read().phase).toBe("checking");
  expect(second.activeBinary()).toBe(previous);
  gate.resolve("0.11.0");
  expect(await upgrade).toMatchObject({ version: "0.11.0", phase: "idle" });
  expect(await readFile(previous, "utf8")).toBe("0.10.1");
  expect(await readFile(join(dirname(dirname(previous)), "companion.dll"), "utf8")).toBe("0.10.1");
  expect(second.activeBinary()).not.toBe(previous);
  expect(registry.stageRelease).toHaveBeenCalledTimes(2);
  expect(registry.pathVersion).toHaveBeenCalledTimes(2);
});

test("failure preserves active release and throttles retries for 24 hours across restarts", async () => {
  const first = createCliUpdater(root);
  await first.setEnabled(true);
  await first.check(false);
  const old = first.activeBinary();
  vi.mocked(registry.latestVersion).mockResolvedValue("0.11.0");
  vi.mocked(registry.stageRelease).mockRejectedValueOnce(new Error("probe failed"));
  const failure = await first.check(true);
  expect(failure).toMatchObject({
    enabled: true,
    version: "0.10.1",
    phase: "error",
    error: "probe failed",
  });
  expect(first.activeBinary()).toBe(old);
  const restarted = createCliUpdater(root);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(failure.checkedAt! + 24 * 60 * 60_000 - 1);
  expect(await restarted.check(false)).toEqual(failure);
  expect(registry.stageRelease).toHaveBeenCalledTimes(2);
  vi.setSystemTime(failure.checkedAt! + 24 * 60 * 60_000);
  expect(await restarted.check(false)).toMatchObject({
    version: "0.11.0",
    phase: "idle",
    error: null,
  });
});

test("the stable release never displaces a newer PATH or managed CLI", async () => {
  const updater = createCliUpdater(root);
  vi.mocked(registry.pathVersion).mockResolvedValueOnce("0.100.0");
  expect(await updater.check(true)).toMatchObject({ version: null, phase: "idle" });
  expect(updater.activeBinary()).toBeNull();
  expect(registry.stageRelease).not.toHaveBeenCalled();
  vi.mocked(registry.pathVersion).mockRejectedValueOnce(new Error("unknown PATH version"));
  expect(await updater.check(true)).toMatchObject({ version: null, phase: "error" });
  await updater.check(true);
  const old = updater.activeBinary();
  vi.mocked(registry.latestVersion).mockResolvedValue("0.9.99");
  expect(await updater.check(true)).toMatchObject({ phase: "idle", version: "0.10.1" });
  expect(updater.activeBinary()).toBe(old);
  expect(registry.stageRelease).toHaveBeenCalledTimes(1);
});

test("restoring PATH invalidates a forced update before promotion and keeps running sessions intact", async () => {
  const updater = createCliUpdater(root);
  await updater.setEnabled(true);
  await updater.check(false);
  const old = updater.activeBinary()!;
  vi.mocked(registry.latestVersion).mockResolvedValue("0.11.0");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.mocked(registry.stageRelease).mockImplementationOnce(async (version, stage) => {
    entered.resolve();
    await resume.promise;
    return fixture(version, stage);
  });
  const upgrade = updater.check(true);
  await entered.promise;
  expect(updater.read().phase).toBe("updating");
  const restored = await createCliUpdater(root).useSystem();
  expect(restored).toMatchObject({ enabled: false, version: null, phase: "idle", checkedAt: null });
  expect(updater.activeBinary()).toBeNull();
  const queued = updater.check(true);
  await updater.useSystem();
  resume.resolve();
  expect(await queued).toEqual(restored);
  expect(await upgrade).toEqual(restored);
  expect(createCliUpdater(root).read()).toEqual(restored);
  expect(await readFile(old, "utf8")).toBe("0.10.1");
  expect(await updater.check(true)).toMatchObject({ version: "0.11.0", enabled: false });
});

test("an interrupted extraction is discarded before retry", async () => {
  const stage = join(root, "codex-cli-updater", "staging");
  await mkdir(stage, { recursive: true });
  await writeFile(join(stage, "release.tgz"), "incomplete archive");
  expect(await createCliUpdater(root).check(true)).toMatchObject({
    version: "0.10.1",
    phase: "idle",
  });
  await expect(stat(stage)).rejects.toMatchObject({ code: "ENOENT" });
});

test("a system CLI upgraded during the initial download keeps precedence", async () => {
  vi.mocked(registry.pathVersion).mockResolvedValueOnce("0.9.0").mockResolvedValueOnce("0.11.0");
  const updater = createCliUpdater(root);
  expect(await updater.check(true)).toMatchObject({ version: null, phase: "idle" });
  expect(registry.stageRelease).toHaveBeenCalledOnce();
  expect(updater.activeBinary()).toBeNull();
});

test("adopting a same-version system CLI does not advertise an upgrade", async () => {
  vi.mocked(registry.pathVersion).mockResolvedValue("0.10.1");
  const notify = vi.fn();
  const result = await createCliUpdater(root, notify).check(true);
  expect(result.version).toBe("0.10.1");
  expect(notify.mock.calls.some(([notice]) => notice !== null)).toBe(false);
});
