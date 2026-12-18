import type { WallpaperThemeRequests } from "@shared/app/workbenchTheme";
import { wallpaperThemes } from "../../../tools/themes/wallpaperThemes";

export function wallpaperThemeRequests(
  root: string,
  pickFile: (types: string) => Promise<string[]>,
  pickFolder: () => Promise<string[]>,
) {
  const store = wallpaperThemes(root);
  return {
    listWallpaperThemes: () => store.list(),
    readWallpaperTheme: ({ id, thumbnail }) => store.read(id, thumbnail),
    deleteWallpaperTheme: ({ id }) => store.remove(id),
    saveWallpaperTheme: (draft) => store.save(draft),
    async pickThemeWallpaper() {
      const [path] = await pickFile("png,jpg,jpeg,webp");
      return path ? store.pickImage(path) : null;
    },
    async importWallpaperTheme() {
      const [path] = await pickFile("codexbun-theme");
      return path ? store.import(path) : null;
    },
    async exportWallpaperTheme({ id }) {
      const [directory] = await pickFolder();
      return directory ? store.export(id, directory) : null;
    },
  } satisfies {
    [K in keyof WallpaperThemeRequests]: (
      params: WallpaperThemeRequests[K]["params"],
    ) => Promise<WallpaperThemeRequests[K]["response"]>;
  };
}
