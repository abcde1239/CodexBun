import { useLayoutEffect, useRef, useState } from "react";
import type {
  PluginPageHandle,
  PluginPageNavigation,
} from "@renderer/features/settings/state/pluginNavigation";

type SettingsDestination =
  | "general"
  | "about"
  | "appearance"
  | "shortcuts"
  | "configuration"
  | "computerUse"
  | "plugins"
  | "pets";

export function useWindowSettingsNavigation(windowRouteKey: string) {
  const [settingsSection, setSettingsSection] = useState<SettingsDestination | null>(null);
  const [requestedPlugin, setRequestedPlugin] = useState<string>();
  const pluginPage = useRef<PluginPageHandle>(null);
  const lastPluginGallery = useRef<PluginPageNavigation>(undefined);
  const [pluginDetailForward, setPluginDetailForward] = useState(false);
  const [pluginManagementOpen, setPluginManagementOpen] = useState(false);
  const [pluginGalleryForward, setPluginGalleryForward] = useState<{
    route: string;
    navigation?: PluginPageNavigation;
  }>();
  const [initialPluginNavigation, setInitialPluginNavigation] = useState<PluginPageNavigation>();
  const canReopenPluginGallery = pluginGalleryForward?.route === windowRouteKey;
  const pluginsOpen = settingsSection === "plugins";
  const showSettings = settingsSection !== null;
  const settingsInvoker = useRef<HTMLElement | null>(null);
  function enterSettings(section: SettingsDestination, pluginId?: string) {
    setPluginGalleryForward(undefined);
    if (pluginsOpen) lastPluginGallery.current = pluginPage.current?.snapshotNavigation(true);
    setInitialPluginNavigation(
      section === "plugins" && !pluginId ? lastPluginGallery.current : undefined,
    );
    setPluginDetailForward(false);
    setRequestedPlugin(pluginId);
    const active = document.activeElement;
    settingsInvoker.current = active instanceof HTMLElement ? active : document.body;
    setSettingsSection(section);
  }
  function openSettings() {
    enterSettings("general");
  }
  function closeSettings({ restoreFocus = true }: { restoreFocus?: boolean } = {}) {
    if (!restoreFocus) settingsInvoker.current = null;
    if (pluginsOpen) lastPluginGallery.current = pluginPage.current?.snapshotNavigation(true);
    setSettingsSection(null);
  }
  function exitPluginGallery() {
    setPluginGalleryForward({
      route: windowRouteKey,
      navigation: pluginPage.current?.snapshotNavigation(),
    });
    closeSettings();
  }
  useLayoutEffect(() => {
    const invoker = settingsInvoker.current;
    if (showSettings || !invoker) return;
    settingsInvoker.current = null;
    const target =
      invoker !== document.body &&
      invoker.isConnected &&
      !invoker.closest("[hidden], [inert], :disabled")
        ? invoker
        : document.getElementById("home");
    target?.focus({ preventScroll: true });
  }, [showSettings]);
  function reopenPluginGallery() {
    enterSettings("plugins");
    setInitialPluginNavigation(pluginGalleryForward?.navigation);
  }
  return {
    settingsSection,
    requestedPlugin,
    pluginPage,
    showSettings,
    pluginsOpen,
    pluginManagementOpen,
    setPluginManagementOpen,
    pluginDetailForward,
    setPluginDetailForward,
    canReopenPluginGallery,
    initialPluginNavigation,
    enterSettings,
    openSettings,
    closeSettings,
    exitPluginGallery,
    reopenPluginGallery,
  };
}
