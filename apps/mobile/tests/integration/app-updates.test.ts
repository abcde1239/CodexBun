// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, vi, expect, test } from "vite-plus/test";
import { expo } from "../../app.json";

const desktop = await vi.hoisted(async () =>
  (await import("../support/desktopReact")).loadDesktopReact(),
);
vi.mock("react", () => desktop.react);
const native = vi.hoisted(() => ({
  feed: vi.fn(),
  verify: vi.fn(),
  prepare: vi.fn(),
  install: vi.fn(),
}));
const requireOptionalNativeModule = vi.hoisted(() => vi.fn(() => native));
vi.mock("expo", () => ({ requireOptionalNativeModule }));
const storage = vi.hoisted(() => ({ getItemAsync: vi.fn(), setItemAsync: vi.fn() }));
vi.mock("expo-secure-store", () => storage);
const appState = vi.hoisted(() => ({
  currentState: "active",
  addEventListener: vi.fn<(event: "change", listener: (state: string) => void) => void>(),
}));
const platform = vi.hoisted((): { OS: "android" | "ios" } => ({ OS: "android" }));
const openURL = vi.hoisted(() => vi.fn());
vi.mock("react-native", () => ({
  AppState: appState,
  Linking: { openURL },
  Platform: platform,
  View: ({ children }: { children?: ReactNode }) => children,
  Text: ({ children }: { children?: ReactNode }) => children,
  Image: () => null,
  ActivityIndicator: () => null,
}));
vi.mock("../../src/shared/ui/Controls", () => ({
  usePalette: () => ({}),
  SettingSwitch: ({ title }: { title: string }) => desktop.react.createElement("button", {}, title),
  Action: ({ label, onPress }: { label: string; onPress: () => void }) =>
    desktop.react.createElement("button", { onClick: onPress }, label),
}));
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
  platform.OS = "android";
  storage.getItemAsync.mockResolvedValue(null);
  storage.setItemAsync.mockResolvedValue(undefined);
  openURL.mockResolvedValue(undefined);
  native.feed.mockResolvedValue(feed(expo.android.versionCode + 1));
  native.verify.mockResolvedValue(true);
  native.prepare.mockResolvedValue(true);
});
test("background checks coalesce and a foreground download opens the system confirmation once", async () => {
  const { updateMobile } = await import("../../src/platform/updates/appUpdates.android");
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
  expect(native.install).toHaveBeenCalledOnce();
  await updateMobile(true);
  expect(native.install).toHaveBeenCalledOnce();
});
test("a download finishing in background waits for another tap without downloading again", async () => {
  const { updateMobile } = await import("../../src/platform/updates/appUpdates.android");
  await updateMobile();
  native.prepare.mockImplementationOnce(async () => {
    appState.currentState = "background";
    return true;
  });
  try {
    await updateMobile();
    expect(native.install).not.toHaveBeenCalled();
  } finally {
    appState.currentState = "active";
  }
  await updateMobile();
  expect(native.prepare).toHaveBeenCalledOnce();
  expect(native.install).toHaveBeenCalledOnce();
});
test("Android versionCode and signature gate installation independently of Windows", async () => {
  const { updateMobile, changeAuto } =
    await import("../../src/platform/updates/appUpdates.android");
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
    const { startUpdateChecks } = await import("../../src/platform/updates/appUpdates.android");
    startUpdateChecks();
    await vi.advanceTimersByTimeAsync(0);
  });
  afterEach(() => {
    appState.currentState = "active";
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("re-enabling starts a check without a lifecycle event and overdue checks wait for foreground", async () => {
    const { changeAuto } = await import("../../src/platform/updates/appUpdates.android");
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
    const { updateMobile } = await import("../../src/platform/updates/appUpdates.android");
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

describe("iOS updates and About", () => {
  beforeEach(() => {
    platform.OS = "ios";
    vi.stubGlobal("__DEV__", false);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("never probes the Android bridge, checks the manifest, or starts the update scheduler", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { startUpdateChecks, updateMobile, changeAuto } =
      await import("../../src/platform/updates/appUpdates");

    startUpdateChecks();
    await changeAuto(false);
    await updateMobile();
    await updateMobile(true);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(requireOptionalNativeModule).not.toHaveBeenCalled();
    for (const operation of Object.values(native)) expect(operation).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(appState.addEventListener).not.toHaveBeenCalled();
    expect(storage.getItemAsync).not.toHaveBeenCalled();
    expect(storage.setItemAsync).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("shows the iOS version and release notes action without any APK controls", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("require", () => 1); // Metro image asset ID
    const { AboutPage } = await import("../../src/features/settings/AboutPage");
    const { settingsMessages } = await import("../../src/features/settings/settings");
    const { act, createElement } = desktop.react;
    const host = document.body.appendChild(document.createElement("div"));
    const root = desktop.dom.createRoot(host);
    try {
      await act(async () => root.render(createElement(AboutPage)));
      expect(host.textContent).toContain(`${expo.version} · iOS`);
      expect(host.textContent).not.toContain("Android");
      const buttons = [...host.querySelectorAll("button")];
      expect(buttons.map((button) => button.textContent)).toEqual([settingsMessages.releases]);
      await act(async () => buttons[0].click());
      expect(openURL).toHaveBeenCalledExactlyOnceWith(
        "https://github.com/abcde1239/CodexBun/releases/latest",
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
