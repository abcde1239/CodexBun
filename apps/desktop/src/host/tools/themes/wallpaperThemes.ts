import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isWallpaperThemeId,
  parseWallpaperTheme,
  themeImageLimit,
  themeNameLimit,
  workbenchThemes,
  type WallpaperTheme,
  type WallpaperThemeDraft,
} from "@shared/app/workbenchTheme";
import {
  packWallpaperTheme,
  parseThemeImageUrl,
  readThemeFile,
  readThemeManifest,
  themeArchiveLimit,
  themeImageUrl,
  themeManifest,
  themeManifestLimit,
  unpackWallpaperTheme,
  validateThemeImage,
} from "./wallpaperThemeAssets";

// All windows and the agent tool share one host. Allocate names and publish in order.
let writes = Promise.resolve();
function mutate<T>(action: () => Promise<T>) {
  const result = writes.then(action);
  writes = result.then(
    () => {},
    () => {},
  );
  return result;
}

const nameKey = (name: string) => name.trim().normalize("NFKC").toLowerCase();
function freeName(name: string, used: Set<string>) {
  if (!used.has(nameKey(name))) return name;
  for (let index = 2; ; index++) {
    const suffix = `（${index}）`;
    let base = name.slice(0, themeNameLimit - suffix.length);
    if (base.charCodeAt(base.length - 1) >= 0xd800 && base.charCodeAt(base.length - 1) <= 0xdbff)
      base = base.slice(0, -1);
    const candidate = base.trimEnd() + suffix;
    if (!used.has(nameKey(candidate))) return candidate;
  }
}

export function wallpaperThemes(root: string) {
  function folder(id: unknown) {
    if (!isWallpaperThemeId(id)) throw Error("主题标识无效。");
    return join(root, id);
  }

  async function manifest(directory: string) {
    return readThemeManifest(
      await readThemeFile(join(directory, "theme.json"), themeManifestLimit),
    );
  }

  async function list() {
    const entries = await readdir(root, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      },
    );
    const themes = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !isWallpaperThemeId(entry.name)) continue;
      const theme = await manifest(folder(entry.name)).catch(() => undefined);
      if (theme) themes.push({ id: entry.name, name: theme.settings.name });
    }
    // Existing profiles may already contain duplicate names. Keep their files untouched.
    const seen = new Set(workbenchThemes.map(({ label }) => nameKey(label)));
    const used = new Set([...seen, ...themes.map(({ name }) => nameKey(name))]);
    for (const theme of themes.sort((a, b) => a.id.localeCompare(b.id))) {
      if (seen.has(nameKey(theme.name))) theme.name = freeName(theme.name, used);
      seen.add(nameKey(theme.name));
      used.add(nameKey(theme.name));
    }
    return themes.sort((left, right) => left.name.localeCompare(right.name));
  }

  async function uniqueSettings(settings: WallpaperTheme, except?: string) {
    const used = new Set(workbenchThemes.map(({ label }) => nameKey(label)));
    for (const item of await list()) if (item.id !== except) used.add(nameKey(item.name));
    return { ...settings, name: freeName(settings.name, used) };
  }

  async function publish(
    settings: WallpaperTheme,
    image?: Awaited<ReturnType<typeof validateThemeImage>>,
  ) {
    settings = await uniqueSettings(settings);
    const id = randomUUID();
    const stage = join(root, `.${id}`);
    const settingsFile = join(stage, "theme.json");
    const imageFile = image && join(stage, image.file);
    await mkdir(root, { recursive: true });
    await mkdir(stage);
    try {
      await writeFile(settingsFile, themeManifest(settings, image?.file), { flag: "wx" });
      if (image && imageFile) await writeFile(imageFile, image.bytes, { flag: "wx" });
      await rename(stage, folder(id));
    } catch (error) {
      await unlink(settingsFile).catch(() => {});
      if (imageFile) await unlink(imageFile).catch(() => {});
      await rmdir(stage).catch(() => {});
      throw error;
    }
    return { id, settings, image: image && themeImageUrl(image) };
  }

  async function read(id: string) {
    const directory = folder(id);
    const { settings, wallpaper } = await manifest(directory);
    const bytes =
      wallpaper &&
      (await readThemeFile(join(directory, wallpaper), themeImageLimit).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      ));
    return { id, settings, image: bytes && wallpaper ? { file: wallpaper, bytes } : undefined };
  }

  return {
    list,
    async remove(id: string) {
      const directory = folder(id);
      return mutate(async () => {
        const stat = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (!stat) return false;
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("主题目录无效。");
        const { wallpaper } = await manifest(directory);
        const files = await readdir(directory, { withFileTypes: true });
        if (
          files.some(
            (file) => !file.isFile() || (file.name !== "theme.json" && file.name !== wallpaper),
          )
        )
          throw Error("主题目录中有其他文件，无法删除。");
        // Commit removal by renaming, then clean up only the validated local files.
        const removed = join(root, `.removed-${randomUUID()}`);
        await rename(directory, removed);
        for (const file of files) await unlink(join(removed, file.name)).catch(() => {});
        await rmdir(removed).catch(() => {});
        return true;
      });
    },
    async read(id: string, thumbnail = false) {
      const { settings, image } = await read(id);
      if (thumbnail && image) {
        const picture = new Bun.Image(image.bytes);
        const { width, height } = await picture.metadata();
        const scale = Math.min(1, 420 / width, 260 / height);
        const preview = await picture
          .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
          .webp()
          .dataurl();
        return { id, settings, image: preview };
      }
      return { id, settings, image: image && themeImageUrl(image) };
    },
    async pickImage(path: string) {
      return themeImageUrl(await validateThemeImage(await readThemeFile(path, themeImageLimit)));
    },
    async save(draft: WallpaperThemeDraft) {
      const settings = parseWallpaperTheme(draft?.settings);
      const image = await parseThemeImageUrl(draft?.image);
      return mutate(() => publish(settings, image));
    },
    // Only the host can revise the theme associated with a chat. Keep its image unchanged.
    async revise(id: string, settings: WallpaperTheme, signal: AbortSignal) {
      return mutate(async () => {
        const directory = folder(id);
        const { wallpaper } = await manifest(directory);
        const next = await uniqueSettings(parseWallpaperTheme(settings), id);
        const temp = join(directory, `.${randomUUID()}.json`);
        try {
          await writeFile(temp, themeManifest(next, wallpaper), { flag: "wx", signal });
          signal.throwIfAborted();
          await rename(temp, join(directory, "theme.json"));
        } catch (error) {
          await unlink(temp).catch(() => {});
          throw error;
        }
        return { id, settings: next };
      });
    },
    async import(path: string) {
      const { settings, image } = await unpackWallpaperTheme(
        await readThemeFile(path, themeArchiveLimit),
      );
      const saved = await mutate(() => publish(settings, image));
      return saved.settings.name === settings.name
        ? saved
        : { ...saved, originalName: settings.name };
    },
    async export(id: string, directory: string) {
      const { settings, image } = await read(id);
      const name = settings.name
        .replace(/[<>:"/\\|?*]/g, "_")
        .replace(/[. ]+$/g, "")
        .slice(0, 40);
      const path = join(directory, `CodexBun-${name}-${randomUUID().slice(0, 8)}.codexbun-theme`);
      const bytes = packWallpaperTheme(settings, image);
      const output = await open(path, "wx");
      try {
        await output.writeFile(bytes);
      } catch (error) {
        await output.close().catch(() => {});
        await unlink(path).catch(() => {});
        throw error;
      }
      await output.close();
      return path;
    },
  };
}
