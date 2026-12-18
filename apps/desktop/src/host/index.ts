import {
  configureBundledOffice,
  desktopBundledOfficeRuntime,
} from "./codex/resources/bundledOffice.ts";
import { openWorkspaceWindow } from "./app/window/openWorkspaceWindow.ts";

export { openWorkspaceWindow };

async function startDesktop() {
  let main: Awaited<ReturnType<typeof openWorkspaceWindow>> | undefined;
  let activationPending = false;
  function activate() {
    if (!main) {
      activationPending = true;
      return;
    }
    main.restoreMainWindow();
  }
  if (process.platform === "win32" && typeof Bun !== "undefined") {
    const { ensureWebViewRuntime } = await import("./platform/windows/webViewRuntime.ts");
    const { acquireDesktopInstance } = await import("./platform/windows/singleInstance.ts");
    if (!(await ensureWebViewRuntime()) || !(await acquireDesktopInstance("CodexBun", activate))) {
      const { Utils } = await import("electrobun/main");
      Utils.quit();
      return;
    }
    configureBundledOffice(desktopBundledOfficeRuntime(process.execPath));
  }
  main = await openWorkspaceWindow();
  if (activationPending) activate();
  if (process.platform === "win32" && typeof Bun !== "undefined") {
    const { listenDesktopStatus } = await import("../../native/chromium/bridge.mjs");
    void listenDesktopStatus()
      .then((close) => process.once("exit", close))
      .catch(() => console.warn("无法提供 Chrome 桥接连接状态。"));
    main.prepareInstallerSelection();
    void main.pruneUnusedCliVersions().catch(() => console.warn("旧托管 CLI 将在下次启动时清理。"));
  }
}

await startDesktop();
