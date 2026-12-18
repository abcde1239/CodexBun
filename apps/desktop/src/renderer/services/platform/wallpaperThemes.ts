import type { WallpaperThemeDraft } from "@shared/app/workbenchTheme";
import { getDesktopRpc } from "./electrobun";

const picker = { maxRequestTime: Infinity };
const transfer = { maxRequestTime: 30_000 };

export const wallpaperThemes = {
  list: async () => (await getDesktopRpc()).request.listWallpaperThemes(),
  read: async (id: string) => (await getDesktopRpc()).request.readWallpaperTheme({ id }, transfer),
  thumbnail: async (id: string) =>
    (await getDesktopRpc()).request.readWallpaperTheme({ id, thumbnail: true }, transfer),
  pick: async () => (await getDesktopRpc()).request.pickThemeWallpaper(undefined, picker),
  save: async (draft: WallpaperThemeDraft) =>
    (await getDesktopRpc()).request.saveWallpaperTheme(draft, transfer),
  remove: async (id: string) =>
    (await getDesktopRpc()).request.deleteWallpaperTheme({ id }, transfer),
  import: async () => (await getDesktopRpc()).request.importWallpaperTheme(undefined, picker),
  export: async (id: string) =>
    (await getDesktopRpc()).request.exportWallpaperTheme({ id }, picker),
};
