import { parseThemeColors, type ThemeColors } from "./workbenchThemeColors";

export const workbenchThemes = [{ value: "default", label: "默认" }] as const;

export const themeImageLimit = 6 * 1024 * 1024;
export const themeNameLimit = 60;
export const themeSurfaceMinimum = 0;

export const defaultWallpaperTheme = {
  name: "我的主题",
  palette: "system" as "system" | "paper-blue",
  colors: {} as ThemeColors,
  cover: "cover" as "cover" | "contain",
  position: "center" as "center" | "top" | "bottom",
  frameInPane: false,
  wallpaperOpacity: 80,
  overlayOpacity: 35,
  overlayTone: "auto" as "auto" | "light" | "dark",
  sidebarOpacity: 90,
  sidebarBlur: 0,
  projectListOpacity: 0,
  listRowOpacity: 100,
  showWelcome: true,
  readingOpacity: 100,
  readingBlur: 0,
  topbarOpacity: 100,
  composerOpacity: 90,
  composerBlur: 8,
  composerRadius: 20,
  composerShadow: 0,
  showInChat: false,
  chatWallpaperOpacity: 80,
};

export type WallpaperTheme = typeof defaultWallpaperTheme;
export type WallpaperThemeDraft = { settings: WallpaperTheme; image?: string };
export type StoredWallpaperTheme = WallpaperThemeDraft & { id: string };
export type WallpaperThemeSummary = { id: string; name: string };

export function isWallpaperThemeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}

export function parseWallpaperTheme(value: unknown): WallpaperTheme {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("主题配置无效。");
  const data = value as Record<string, unknown>;
  const { name, cover, position, showInChat, overlayTone = "auto", palette = "system" } = data;
  const { showWelcome = true, frameInPane = false } = data;
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > themeNameLimit ||
    Array.from(name).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    (cover !== "cover" && cover !== "contain") ||
    (position !== "center" && position !== "top" && position !== "bottom") ||
    (overlayTone !== "auto" && overlayTone !== "light" && overlayTone !== "dark") ||
    (palette !== "system" && palette !== "paper-blue") ||
    typeof showInChat !== "boolean" ||
    typeof showWelcome !== "boolean" ||
    typeof frameInPane !== "boolean"
  )
    throw new Error("主题配置无效。");

  function number(key: keyof WallpaperTheme, max = 100, min = 0) {
    const value = data[key];
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new Error("主题设置超出可用范围。");
    return value;
  }
  return {
    name: name.trim(),
    cover,
    position,
    frameInPane,
    showInChat,
    overlayTone,
    palette,
    colors: parseThemeColors(data.colors),
    wallpaperOpacity: number("wallpaperOpacity"),
    overlayOpacity: number("overlayOpacity"),
    sidebarOpacity: number("sidebarOpacity", 100, themeSurfaceMinimum),
    sidebarBlur: data.sidebarBlur === undefined ? 0 : number("sidebarBlur", 24),
    projectListOpacity: data.projectListOpacity === undefined ? 0 : number("projectListOpacity"),
    listRowOpacity: data.listRowOpacity === undefined ? 100 : number("listRowOpacity"),
    showWelcome,
    readingOpacity:
      data.readingOpacity === undefined ? 100 : number("readingOpacity", 100, themeSurfaceMinimum),
    readingBlur: data.readingBlur === undefined ? 0 : number("readingBlur", 24),
    topbarOpacity:
      data.topbarOpacity === undefined ? 100 : number("topbarOpacity", 100, themeSurfaceMinimum),
    composerOpacity: number("composerOpacity", 100, themeSurfaceMinimum),
    composerBlur: number("composerBlur", 24),
    composerRadius: data.composerRadius === undefined ? 20 : number("composerRadius", 32),
    composerShadow: data.composerShadow === undefined ? 0 : number("composerShadow", 30),
    chatWallpaperOpacity: number("chatWallpaperOpacity"),
  };
}

export type WallpaperThemeRequests = {
  listWallpaperThemes: { params: undefined; response: WallpaperThemeSummary[] };
  readWallpaperTheme: {
    params: { id: string; thumbnail?: boolean };
    response: StoredWallpaperTheme;
  };
  pickThemeWallpaper: { params: undefined; response: string | null };
  saveWallpaperTheme: { params: WallpaperThemeDraft; response: StoredWallpaperTheme };
  deleteWallpaperTheme: { params: { id: string }; response: boolean };
  importWallpaperTheme: {
    params: undefined;
    response: (StoredWallpaperTheme & { originalName?: string }) | null;
  };
  exportWallpaperTheme: { params: { id: string }; response: string | null };
};
