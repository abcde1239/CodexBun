import { useApplyMotionPreference } from "./motionPreference";
import { createElement, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import {
  isWallpaperThemeId,
  type StoredWallpaperTheme,
  type WallpaperThemeDraft,
} from "@shared/app/workbenchTheme";
import { isDesktop } from "@renderer/services/platform/electrobun";
import { wallpaperThemes } from "@renderer/services/platform/wallpaperThemes";
import { WallpaperThemeColors } from "../components/appearance/WallpaperThemeColors";

export function forgetWorkbenchTheme(id: string) {
  if (cachedTheme?.id === id) cachedTheme = undefined;
  if (read().value === id) choose("default");
}

const key = "codexBun.appearance.workbenchTheme";
const changes = new EventTarget();
const initial = { value: "default", saveError: false };
let snapshot = initial;
let cachedTheme: StoredWallpaperTheme | undefined;

function valid(value: unknown): value is string {
  return value === "default" || isWallpaperThemeId(value);
}

function read() {
  if (snapshot.saveError) return snapshot;
  let value = "default";
  try {
    const stored = localStorage.getItem(key);
    if (valid(stored)) value = stored;
  } catch {
    // An unreadable preference uses the default theme.
  }
  if (snapshot.value !== value) snapshot = { value, saveError: false };
  return snapshot;
}

function subscribe(notify: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== key && event.key !== null) return;
    if (snapshot.saveError) snapshot = initial;
    notify();
  }
  changes.addEventListener("change", notify);
  window.addEventListener("storage", sync);
  return () => {
    changes.removeEventListener("change", notify);
    window.removeEventListener("storage", sync);
  };
}

function choose(value: string) {
  if (!valid(value)) return;
  try {
    localStorage.setItem(key, value);
    snapshot = { value, saveError: false };
  } catch {
    snapshot = { value, saveError: true };
  }
  changes.dispatchEvent(new Event("change"));
}

export function useWorkbenchThemePreference() {
  return { ...useSyncExternalStore(subscribe, read, () => initial), choose };
}

export function applySavedWorkbenchTheme(theme: StoredWallpaperTheme) {
  cachedTheme = theme;
  // A conversation edit can revise the selected theme without changing its id.
  if (snapshot.value === theme.id) snapshot = { ...snapshot };
  choose(theme.id);
}

export function useWallpaperImage(data?: string) {
  const [picture, setPicture] = useState<{ data: string; url: string }>();
  useEffect(() => {
    if (!data) return;
    let url: string | undefined;
    try {
      const comma = data.indexOf(",");
      const mime = data.slice(5, comma).split(";")[0];
      const bytes = Uint8Array.from(atob(data.slice(comma + 1)), (character) =>
        character.charCodeAt(0),
      );
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      setPicture({ data, url });
    } catch {
      return;
    }
    return () => URL.revokeObjectURL(url);
  }, [data]);
  return picture?.data === data ? picture?.url : undefined;
}

export function wallpaperThemeVariables({ settings }: WallpaperThemeDraft, url?: string) {
  return {
    "--theme-wallpaper": url ? `url("${url}")` : "none",
    "--theme-picture-size": settings.cover,
    "--theme-picture-position": settings.position,
    "--theme-picture-opacity": `${settings.wallpaperOpacity}%`,
    "--theme-chat-picture-opacity": `${settings.chatWallpaperOpacity}%`,
    "--theme-overlay-opacity": `${settings.overlayOpacity}%`,
    "--theme-overlay-color": { auto: "var(--surface-page)", light: "#fff", dark: "#000" }[
      settings.overlayTone
    ],
    "--theme-sidebar-opacity": `${settings.sidebarOpacity}%`,
    "--theme-project-list-opacity": `${settings.projectListOpacity}%`,
    "--theme-list-row-opacity": `${settings.listRowOpacity}%`,
    "--theme-reading-opacity": `${settings.readingOpacity}%`,
    "--theme-reading-blur": settings.readingBlur ? `blur(${settings.readingBlur}px)` : "none",
    "--theme-topbar-opacity": `${settings.topbarOpacity}%`,
    "--theme-sidebar-blur": settings.sidebarBlur ? `blur(${settings.sidebarBlur}px)` : "none",
    "--theme-composer-opacity": `${settings.composerOpacity}%`,
    "--theme-composer-radius": `${settings.composerRadius}px`,
    "--theme-composer-shadow": settings.composerShadow
      ? `0 3px 14px rgb(0 0 0 / ${settings.composerShadow}%)`
      : "none",
    "--theme-composer-blur":
      settings.composerBlur > 0 ? `blur(${settings.composerBlur}px)` : "none",
  };
}

export function WorkbenchTheme() {
  useApplyMotionPreference();
  const { value } = useWorkbenchThemePreference();
  const [loaded, setLoaded] = useState<StoredWallpaperTheme>();
  useEffect(() => {
    if (!isDesktop || !isWallpaperThemeId(value) || cachedTheme?.id === value) return;
    let current = true;
    void wallpaperThemes
      .read(value)
      .then((theme) => {
        if (!current) return;
        cachedTheme = theme;
        setLoaded(theme);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [value]);
  const theme = cachedTheme?.id === value ? cachedTheme : loaded?.id === value ? loaded : undefined;
  const picture = useWallpaperImage(theme?.image);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!theme) return;
    root.dataset.workbenchTheme = "wallpaper";
    root.dataset.themePalette = theme.settings.palette;
    if (theme.settings.frameInPane) root.dataset.wallpaperInPane = "";
    if (theme.settings.showWelcome === false) root.dataset.hideWallpaperWelcome = "";
    if (picture) root.dataset.themeWallpaper = theme.settings.showInChat ? "all" : "home";
    const variables = Object.entries(wallpaperThemeVariables(theme, picture));
    for (const [property, token] of variables) root.style.setProperty(property, token);
    return () => {
      delete root.dataset.workbenchTheme;
      delete root.dataset.themePalette;
      delete root.dataset.wallpaperInPane;
      delete root.dataset.hideWallpaperWelcome;
      delete root.dataset.themeWallpaper;
      for (const [property] of variables) root.style.removeProperty(property);
    };
  }, [theme, picture]);
  return theme ? createElement(WallpaperThemeColors, { colors: theme.settings.colors }) : null;
}
