import { afterEach, beforeEach, describe, vi, expect, test } from "vite-plus/test";
import { expo } from "../../app.json";
const native = vi.hoisted(() => ({
  feed: vi.fn(),
  verify: vi.fn(),
  prepare: vi.fn(),
  install: vi.fn(),
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => native }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => {},
}));
const appState = vi.hoisted(() => ({
  currentState: "active",
  addEventListener: vi.fn<(event: "change", listener: (state: string) => void) => void>(),
}));
vi.mock("react-native", () => ({ AppState: appState }));
const asset = { tag: "v1.0.0", version: "1.0.1", sha256: "c".repeat(64), bytes: 100 };
function feed(code: number) {
  const payload = JSON.stringify({
    product: "CodexBun",
    schemaVersion: 1,
    channel: "stable",
    windows: { ...asset, arch: "x64" },
    android: { ...asset, package: expo.android.package, versionCode: code },
  });
  return JSON.stringify({ keyId: "codexbun-1", payload, signature: "a".repeat(86) + "==" });
}
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  native.feed.mockResolvedValue(feed(expo.android.versionCode + 1));
  native.verify.mockResolvedValue(true);
  native.prepare.mockResolvedValue(true);
});
test("foreground checks coalesce and never download or open an installer without two distinct actions", async () => {
  const { updateMobile } = await import("../../src/platform/updates/appUpdates");
  await Promise.all([updateMobile(true), updateMobile(true)]);
  await updateMobile(true);
  expect(native.feed).toHaveBeenCalledOnce();
  expect(native.prepare).not.toHaveBeenCalled();
  await updateMobile();
  expect(native.prepare).toHaveBeenCalledWith(
    asset.tag,
    asset.bytes,
    asset.sha256,
    expo.android.versionCode + 1,
  );
  expect(native.install).not.toHaveBeenCalled();
  await updateMobile();
  expect(native.install).toHaveBeenCalledOnce();
  await updateMobile(true);
  expect(native.install).toHaveBeenCalledOnce();
});
test("Android versionCode and signature gate installation independently of Windows", async () => {
  const { updateMobile, changeAuto } = await import("../../src/platform/updates/appUpdates");
  await changeAuto(false);
  await updateMobile(true);
  expect(native.feed).not.toHaveBeenCalled();
  native.feed.mockResolvedValueOnce(feed(expo.android.versionCode));
  await updateMobile();
  native.verify.mockResolvedValue(false);
  await updateMobile();
  await updateMobile();
  expect(native.prepare).not.toHaveBeenCalled();
  expect(native.install).not.toHaveBeenCalled();
});

describe("foreground update scheduler", () => {
  const minute = 60_000;
  const hour = 60 * minute;
  function transition(state: "active" | "background") {
    appState.currentState = state;
    for (const [, listener] of appState.addEventListener.mock.calls) listener(state);
  }
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("__DEV__", false);
    const { startUpdateChecks } = await import("../../src/platform/updates/appUpdates");
    startUpdateChecks();
    await vi.advanceTimersByTimeAsync(0);
  });
  afterEach(() => {
    appState.currentState = "active";
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("re-enabling starts a check without a lifecycle event and overdue checks wait for foreground", async () => {
    const { changeAuto } = await import("../../src/platform/updates/appUpdates");
    await changeAuto(false);
    await vi.advanceTimersByTimeAsync(minute);
    await changeAuto(true);
    await vi.advanceTimersByTimeAsync(minute - 1);
    expect(native.feed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(native.feed).toHaveBeenCalledOnce();

    transition("background");
    await vi.advanceTimersByTimeAsync(12 * hour);
    expect(native.feed).toHaveBeenCalledOnce();
    transition("active");
    await vi.advanceTimersByTimeAsync(minute - 1);
    expect(native.feed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(native.feed).toHaveBeenCalledTimes(2);
  });

  test("a failed manual check retries in one hour, then resumes the twelve-hour interval", async () => {
    const { updateMobile } = await import("../../src/platform/updates/appUpdates");
    native.feed.mockResolvedValue(feed(expo.android.versionCode));
    await vi.advanceTimersByTimeAsync(minute);
    expect(native.feed).toHaveBeenCalledOnce();

    native.feed.mockRejectedValueOnce(new Error("offline"));
    await updateMobile();
    expect(native.feed).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(hour - 1);
    expect(native.feed).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(native.feed).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(12 * hour - 1);
    expect(native.feed).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(native.feed).toHaveBeenCalledTimes(4);
  });
});
