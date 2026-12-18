import { locale } from "@codexbun/presentation/locale";
import { createRoot } from "react-dom/client";
import { useLayoutEffect } from "react";
import { HoverTagLayer } from "./features/layout/HoverTagLayer";
import { App } from "./App";
import { WindowApprovalLayer } from "./features/threads/components/approvals/HostApprovalCard";
import "./style.css";
import { applyStartupTheme } from "./features/layout/hooks/useThemePreference";
import { registerDesktopThemeHandlers } from "./services/platform/electrobun";
import { reportRendererReady } from "./services/platform/windowChrome";
import { WorkbenchTheme } from "./features/settings/preferences/workbenchThemePreference";

function DesktopRoot() {
  useLayoutEffect(() => {
    // The hidden WebView can commit React, even when it has no animation frames.
    void reportRendererReady().catch((error) => {
      console.warn("Could not report that the renderer is ready", error);
    });
  }, []);
  return (
    <>
      <WorkbenchTheme />
      <App />
      <WindowApprovalLayer />
      <HoverTagLayer />
    </>
  );
}

registerDesktopThemeHandlers({
  async sampleThemeImage({ image }) {
    const { sampleThemeImage } = await import("./features/settings/utils/imageTheme");
    return sampleThemeImage(image);
  },
  async applyAgentTheme({ id }) {
    const { applySavedWorkbenchTheme } =
      await import("./features/settings/preferences/workbenchThemePreference");
    const { wallpaperThemes } = await import("./services/platform/wallpaperThemes");
    const saved = await wallpaperThemes.read(id);
    applySavedWorkbenchTheme(saved);
    return true;
  },
});
applyStartupTheme();
document.documentElement.lang = locale;
const root = document.getElementById("app");
if (root) createRoot(root).render(<DesktopRoot />);
