import type { BrowserWindow } from "electrobun/main";
import { openExternalHttpsLink } from "../externalWebLink.ts";
import { parseExternalWebLink } from "../../../../shared/computer/externalWebLink.ts";
import {
  createPreviewProfiles,
  previewProfileName,
} from "../../../platform/windows/browser/browserSiteData.ts";
import { closeSynchronously, createBrowserTabs } from "./browserTabs.ts";
import type { BrowserTabCommand, BrowserTabState } from "../../../../shared/computer/browserTab.ts";

type BrowserSdk = Pick<
  typeof import("electrobun/main"),
  "BrowserWindow" | "BrowserView" | "Session" | "Utils" | "BuildConfig" | "default"
>;
export function createLinkBrowser(sdk: BrowserSdk) {
  const windows = new Set<BrowserWindow>();
  const sites = new Set<string>();
  const tabs = createBrowserTabs(
    sdk.BrowserView,
    record,
    (id) => {
      closeSynchronously(
        ...["did-navigate", "did-navigate-in-page", "dom-ready"].map(
          (name) => () => sdk.default.events.removeAllListeners(name + "-" + id),
        ),
      );
    },
    (url) => sdk.Utils.openExternal(url),
  );
  let operation: Promise<unknown> = Promise.resolve();
  let profiles: ReturnType<typeof createPreviewProfiles> | undefined;
  function windowsProfiles() {
    return (profiles ??= createPreviewProfiles(
      sdk.Utils.paths.appData,
      sdk.Utils.paths.userData,
      sdk.BuildConfig.getSync().channel,
    ));
  }
  let disposed = false;
  function requireOpen() {
    if (disposed) throw new Error("Window closed");
  }
  function sequence<T>(action: () => Promise<T>) {
    const result = operation.then(() => {
      requireOpen();
      return action();
    });
    operation = result.catch(() => {});
    return result;
  }
  function closePreviews() {
    closeSynchronously(
      () => tabs.closeAll(),
      ...Array.from(windows, (preview) => () => preview.close()),
    );
  }
  function record(url: string) {
    const origin = new URL(url).origin;
    sites.delete(origin);
    sites.add(origin);
    if (sites.size > 50) sites.delete(sites.values().next().value!);
  }
  async function openPreview(url: string) {
    if (process.platform === "win32" && process.env.WEBVIEW2_USER_DATA_FOLDER)
      throw new Error("WebView2 数据目录已被外部配置覆盖，无法隔离网页预览。");
    const profile =
      process.platform === "win32" ? await windowsProfiles().current() : previewProfileName;
    requireOpen();
    const protocols = { views: false, appData: false };
    const frame = { width: 960, height: 680 };
    const preview = new sdk.BrowserWindow({
      title: new URL(url).host + " · CodexBun",
      frame,
      hidden: true,
      sandbox: true,
      allowedProtocols: protocols,
    });
    try {
      // BrowserWindow creates a default view. Only the separate, partitioned view loads sites.
      preview.webview.remove();
      const content = new sdk.BrowserView({
        windowId: preview.id,
        frame: { x: 0, y: 0, ...frame },
        autoResize: true,
        partition: "persist:" + profile,
        sandbox: true,
        allowedProtocols: protocols,
      });
      content.setNavigationRules(["^*", "https://*"]);
      content.on("did-navigate", (event) => {
        const data = event && typeof event === "object" && "data" in event && event.data;
        const page = parseExternalWebLink(
          data && typeof data === "object" && "detail" in data && data.detail,
        );
        preview.setTitle((page?.host ?? "网页预览") + " · CodexBun");
      });
      content.loadURL(url);
      windows.add(preview);
      preview.on("close", () => windows.delete(preview));
      preview.show();
    } catch (error) {
      preview.close();
      throw error;
    }
  }
  return {
    tab(command: BrowserTabCommand, windowId: number, publish: (state: BrowserTabState) => void) {
      return sequence(async () => {
        if (process.platform !== "win32" || process.env.WEBVIEW2_USER_DATA_FOLDER)
          throw new Error("当前运行环境无法隔离内置浏览器。");
        const { browserControls } =
          await import("../../../platform/windows/browser/browserControls.ts");
        const profile = command.action === "open" ? await windowsProfiles().current() : "";
        requireOpen();
        tabs.run(command, { windowId, publish }, profile, browserControls());
      });
    },
    cleanupRetiredProfiles: () =>
      sequence(async () => {
        if (process.platform === "win32") {
          const store = windowsProfiles();
          await store.prune(await store.current());
        }
      }),
    open(
      this: void,
      params: { url: string; destination?: "system" | "builtin"; remember?: boolean },
    ) {
      requireOpen();
      if (params?.destination === "builtin") {
        const link = parseExternalWebLink(params.url);
        if (!link) throw new Error("Only HTTPS addresses without credentials are supported.");
        return sequence(async () => {
          await openPreview(link.url);
          if (params.remember === true) record(link.url);
        });
      }
      openExternalHttpsLink(params?.url, (url) => {
        if (!sdk.Utils.openExternal(url)) return false;
        if (params.remember === true) record(url);
        return true;
      });
    },
    list: () => [...sites].reverse(),
    removeSites(this: void, { origins }: { origins: string[] }) {
      if (
        !Array.isArray(origins) ||
        origins.length > 50 ||
        !origins.every((site) => typeof site === "string")
      )
        throw new Error("无效的网站记录。");
      for (const origin of origins) sites.delete(origin);
      return [...sites].reverse();
    },
    clearHistory(this: void) {
      sites.clear();
    },
    clearSiteData: () =>
      sequence(async () => {
        closePreviews();
        // 2.0.7's Windows session clear targets the first live view, ignoring the partition.
        if (process.platform === "win32") return windowsProfiles().reset();
        sdk.Session.fromPartition("persist:" + previewProfileName).clearStorageData("all");
        return { pending: false };
      }),
    closePreviews,
    dispose() {
      if (disposed) return;
      disposed = true;
      closePreviews();
    },
  };
}
