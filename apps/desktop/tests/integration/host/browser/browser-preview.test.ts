import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPreviewProfiles,
  previewProfileName,
} from "@host/platform/windows/browser/browserSiteData";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { createLinkBrowser } from "@host/tools/browser/preview/browserPreview.ts";
import { createBrowserTabs } from "@host/tools/browser/preview/browserTabs.ts";

async function fixture() {
  const appData = await mkdtemp(join(tmpdir(), "browser-preview-"));
  onTestFinished(() => rm(appData, { recursive: true, force: true }));
  const remove = vi.fn(),
    rules = vi.fn(),
    load = vi.fn(),
    close = vi.fn(),
    show = vi.fn();
  const viewOptions = vi.fn(),
    windowOptions = vi.fn(),
    clearStorageData = vi.fn();
  const fromPartition = vi.fn(() => ({ clearStorageData })),
    openExternal = vi.fn(() => true);
  const sdk = {
    BrowserWindow: class {
      id = 42;
      webview = { remove };
      close = close;
      show = show;
      on = vi.fn();
      constructor(options: unknown) {
        windowOptions(options);
      }
    },
    BrowserView: class {
      setNavigationRules = rules;
      loadURL = load;
      on = vi.fn();
      constructor(options: unknown) {
        viewOptions(options);
      }
    },
    BuildConfig: { getSync: () => ({ channel: "dev" }) },
    Session: { fromPartition },
    Utils: {
      openExternal,
      paths: { appData, userData: join(appData, "com.test", "dev") },
    },
  };
  const browser = createLinkBrowser(sdk as unknown as Parameters<typeof createLinkBrowser>[0]);
  return {
    browser,
    viewOptions,
    windowOptions,
    rules,
    load,
    close,
    show,
    fromPartition,
    clearStorageData,
    openExternal,
  };
}
test("isolates the preview before its first navigation and records only origins", async () => {
  const f = await fixture();
  const url = "https://example.invalid/path?token=secret";
  await f.browser.open({ url, destination: "builtin", remember: true });
  const isolated = { sandbox: true, allowedProtocols: { views: false, appData: false } };
  expect(f.windowOptions.mock.calls[0][0]).toMatchObject(isolated);
  expect(f.viewOptions.mock.calls[0][0]).toMatchObject({
    ...isolated,
    windowId: 42,
    partition: "persist:codexbun-web-preview",
  });
  expect(f.viewOptions.mock.calls[0][0]).not.toHaveProperty("rpc");
  expect(f.rules).toHaveBeenCalledWith(["^*", "https://*"]);
  expect(f.rules.mock.invocationCallOrder[0]).toBeLessThan(f.load.mock.invocationCallOrder[0]!);
  expect(f.load).toHaveBeenCalledWith(url);
  expect(f.openExternal).not.toHaveBeenCalled();
  expect(f.browser.list()).toEqual(["https://example.invalid"]);
  await f.browser.open({ url: "https://example.invalid:8443/path", remember: true });
  expect(f.browser.removeSites({ origins: ["https://example.invalid:8443"] })).toEqual([
    "https://example.invalid",
  ]);
  expect(f.browser.removeSites({ origins: [] })).toEqual(["https://example.invalid"]);
  f.browser.closePreviews();
  expect(f.close).toHaveBeenCalledOnce();
  f.browser.clearHistory();
  expect(f.browser.list()).toEqual([]);
});
test("clears only the named preview profile and preserves the workbench", async () => {
  const appData = await mkdtemp(join(tmpdir(), "browser-clear-"));
  try {
    const root = join(appData, "com.test", "dev");
    const profiles = join(root, "WebView2", "Partitions");
    for (const name of [previewProfileName, "default"]) {
      await mkdir(join(profiles, name), { recursive: true });
      await writeFile(join(profiles, name, "state"), "keep");
    }
    const store = createPreviewProfiles(appData, root, "dev");
    await store.reset();
    await expect(readFile(join(profiles, previewProfileName, "state"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await readFile(join(profiles, "default", "state"), "utf8")).toBe("keep");
    expect(await store.current()).not.toBe(previewProfileName);
    expect(await store.prune(await store.current())).toBe(false);
  } finally {
    await rm(appData, { recursive: true, force: true });
  }
});
test("keeps native window cleanup synchronous and closes peers after one throws", async () => {
  const f = await fixture();
  const failure = new Error("native window close failed");
  f.close.mockImplementationOnce(() => {
    throw failure;
  });
  await f.browser.open({ url: "https://one.invalid/", destination: "builtin" });
  await f.browser.open({ url: "https://two.invalid/", destination: "builtin" });
  expect(() => f.browser.dispose()).toThrow(expect.objectContaining({ errors: [failure] }));
  expect(f.close).toHaveBeenCalledTimes(2);
  expect(() => f.browser.open({ url: "https://three.invalid/" })).toThrow("Window closed");
});

test("removes native tabs and reports closed states even when a listener or view rejects cleanup", () => {
  let nextId = 0;
  const remove = vi.fn<(id: number) => void>();
  const removeListeners = vi.fn<(id: number) => void>();
  const listenerFailure = new Error("listener removal failed");
  const viewFailure = new Error("view removal failed");
  removeListeners.mockImplementationOnce(() => {
    throw listenerFailure;
  });
  remove.mockImplementationOnce(() => {
    throw viewFailure;
  });
  const View = class {
    id = ++nextId;
    on() {}
    setNavigationRules() {}
    loadURL() {}
    remove() {
      remove(this.id);
    }
  } as unknown as Parameters<typeof createBrowserTabs>[0];
  const controls = { webviewSetHidden: vi.fn() } as unknown as Parameters<
    ReturnType<typeof createBrowserTabs>["run"]
  >[3];
  const publish = vi.fn();
  const tabs = createBrowserTabs(View, vi.fn(), removeListeners, () => true);
  for (const key of ["one", "two"]) {
    tabs.run(
      { key, action: "open", url: "https://example.invalid/", remember: false },
      { windowId: 1, publish },
      "test",
      controls,
    );
  }
  expect(() => tabs.closeAll()).toThrow(
    expect.objectContaining({
      errors: [expect.objectContaining({ errors: [listenerFailure, viewFailure] })],
    }),
  );
  expect(removeListeners.mock.calls).toEqual([[1], [2]]);
  expect(remove.mock.calls).toEqual([[1], [2]]);
  expect(publish.mock.calls.map(([state]) => [state.key, state.closed])).toEqual([
    ["one", true],
    ["two", true],
  ]);
  tabs.closeAll();
  expect(remove).toHaveBeenCalledTimes(2);
});

test("history is opt-in, deduplicated and capped for successful opens", async () => {
  const { browser, openExternal } = await fixture();
  await browser.open({ url: "https://private.invalid/no-record" });
  expect(browser.list()).toEqual([]);
  for (let n = 0; n <= 50; n++)
    await browser.open({ url: `https://test${n}.invalid/p#fragment`, remember: true });
  await browser.open({ url: "https://test1.invalid/other", remember: true });
  expect(browser.list()).toHaveLength(50);
  expect(browser.list()[0]).toBe("https://test1.invalid");
  openExternal.mockReturnValue(false);
  expect(() => browser.open({ url: "https://failed.invalid/", remember: true })).toThrow();
  expect(browser.list()).not.toContain("https://failed.invalid");
});
