import type { BrowserView } from "electrobun/main";
import {
  parseBrowserAddress,
  type BrowserTabCommand,
  type BrowserTabState,
} from "../../../../shared/computer/browserTab.ts";
import type { browserControls } from "../../../platform/windows/browser/browserControls.ts";

type Controls = ReturnType<typeof browserControls>;
type Owner = { windowId: number; publish: (event: BrowserTabState) => void };
const noMasks = Buffer.from("[]\0");

export function closeSynchronously(...actions: (() => void)[]) {
  const errors: unknown[] = [];
  for (const action of actions) {
    try {
      action();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "未能关闭部分浏览器资源。");
}

export function createBrowserTabs(
  View: typeof BrowserView,
  record: (url: string) => void,
  removeListeners: (id: number) => void,
  openExternal: (url: string) => boolean,
) {
  const tabs = new Map<
    string,
    { view: BrowserView; url: string; localOrigins: Set<string>; closed: () => void }
  >();
  function close(key: string) {
    const tab = tabs.get(key);
    if (!tab) return;
    tabs.delete(key);
    closeSynchronously(
      () => removeListeners(tab.view.id),
      () => tab.view.remove(),
      tab.closed,
    );
  }
  return {
    closeAll() {
      closeSynchronously(...Array.from(tabs.keys(), (key) => () => close(key)));
    },
    run(command: BrowserTabCommand, owner: Owner, profile: string, native: Controls) {
      const { key, action } = command;
      if (!/^[\w:-]{1,100}$/.test(key)) throw new Error("无效的浏览器标签。");
      let tab = tabs.get(key);
      if (action === "close") return close(key);
      if (action === "open" || action === "navigate") {
        const link = parseBrowserAddress(command.url);
        if (!link) throw new Error("请输入 HTTPS 或本机开发地址。");
        if (action === "open") {
          if (tab) throw new Error("浏览器标签已打开。");
          const view = new View({
            windowId: owner.windowId,
            frame: { x: 0, y: 0, width: 1, height: 1 },
            autoResize: false,
            sandbox: true,
            allowedProtocols: { views: false, appData: false },
            partition: "persist:" + profile,
          });
          const notify = () => {
            const current = tabs.get(key);
            if (current?.view !== view) return;
            owner.publish({
              key,
              url: current.url,
              back: native.webviewCanGoBack(view.id),
              forward: native.webviewCanGoForward(view.id),
            });
          };
          tab = {
            view,
            url: link.url,
            localOrigins: new Set(),
            closed: () =>
              owner.publish({ key, url: "", back: false, forward: false, closed: true }),
          };
          tabs.set(key, tab);
          try {
            native.webviewSetHidden(view.id, true);
            const update = (event: unknown) => {
              const current = tabs.get(key);
              if (current?.view !== view) return;
              const detail = (event as { data?: { detail?: unknown } })?.data?.detail;
              let address = detail;
              if (typeof detail === "string" && detail.startsWith("{")) {
                try {
                  address = JSON.parse(detail)?.url;
                } catch {
                  return;
                }
              }
              const page = parseBrowserAddress(address);
              if (page) current.url = page.url;
              notify();
            };
            view.on("did-navigate", update);
            view.on("did-navigate-in-page", update);
            view.on("dom-ready", update);
          } catch (error) {
            close(key);
            throw error;
          }
        }
        if (!tab) throw new Error("浏览器标签已关闭。");
        try {
          if (link.url.startsWith("http:")) tab.localOrigins.add(new URL(link.url).origin);
          tab.view.setNavigationRules([
            "^*",
            "https://*",
            ...Array.from(tab.localOrigins, (origin) => origin + "/*"),
          ]);
          tab.view.loadURL(link.url);
          // The external-link history only offers HTTPS destinations.
          if (command.remember && link.url.startsWith("https:")) record(link.url);
        } catch (error) {
          if (action === "open") close(key);
          throw error;
        }
        return;
      }
      if (!tab) throw new Error("浏览器标签已关闭。");
      const id = tab.view.id;
      if (action === "layout") {
        const frame = command.frame;
        if (frame) {
          if (
            ![frame.x, frame.y, frame.width, frame.height].every(
              (n) => Number.isFinite(n) && n >= 0 && n <= 65536,
            )
          )
            throw new Error("无效的浏览区域。");
          native.resizeWebview(id, frame.x, frame.y, frame.width, frame.height, noMasks);
        }
        native.webviewSetHidden(id, !frame);
      } else if (action === "back") native.webviewGoBack(id);
      else if (action === "forward") native.webviewGoForward(id);
      else if (action === "reload") native.webviewReload(id);
      else if (action === "external" && !openExternal(tab.url))
        throw new Error("无法在默认浏览器中打开网页。");
    },
  };
}
