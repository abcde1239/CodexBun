import type { DesktopRPC } from "@shared/desktopRpc.ts";
import type { createLinkBrowser } from "../../../tools/browser/preview/browserPreview.ts";
import { openChromeLoginWindow } from "../../../platform/windows/browser/chromeSurfaceLaunch.ts";
import type { DesktopRequests } from "./types.ts";

export function browserRequests(
  linkBrowser: ReturnType<typeof createLinkBrowser>,
  windowId: () => number,
  browserTabChanged: (state: DesktopRPC["webview"]["messages"]["browserTabChanged"]) => void,
) {
  return {
    openExternalHttpsLink: linkBrowser.open,
    browserTab: (command): Promise<void> => linkBrowser.tab(command, windowId(), browserTabChanged),
    listOpenedSites: linkBrowser.list,
    removeOpenedSites: linkBrowser.removeSites,
    openComputerBrowserProfile: () => openChromeLoginWindow(),
    clearOpenedSites: linkBrowser.clearHistory,
    clearBrowserSiteData: linkBrowser.clearSiteData,
  } satisfies Partial<DesktopRequests>;
}
