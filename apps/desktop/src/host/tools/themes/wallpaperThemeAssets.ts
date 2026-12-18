import { open } from "node:fs/promises";
import { zipSync } from "fflate";
import { fromBufferPromise } from "yauzl";
import {
  parseWallpaperTheme,
  themeImageLimit,
  type WallpaperTheme,
} from "@shared/app/workbenchTheme";

const manifestLimit = 16 * 1024;
export const themeArchiveLimit = themeImageLimit + 2 * manifestLimit;
type ImageFile = "wallpaper.png" | "wallpaper.jpg" | "wallpaper.webp";
type ThemeImage = { file: ImageFile; bytes: Buffer };
const imageTypes: Record<ImageFile, string> = {
  "wallpaper.png": "png",
  "wallpaper.jpg": "jpeg",
  "wallpaper.webp": "webp",
};
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const jpegSignature = Buffer.from("ffd8ff", "hex");

function imageFile(bytes: Buffer): ImageFile | undefined {
  if (bytes.subarray(0, 8).equals(pngSignature)) return "wallpaper.png";
  if (bytes.subarray(0, 3).equals(jpegSignature)) return "wallpaper.jpg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP")
    return "wallpaper.webp";
}

export function isThemeImageFile(name: unknown): name is ImageFile {
  return typeof name === "string" && Object.hasOwn(imageTypes, name);
}

export async function readThemeFile(path: string, limit: number) {
  const handle = await open(path, "r");
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > limit) throw Error("主题素材或文件过大。");
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw Error("读取时主题文件发生变化。");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export function readThemeManifest(bytes: Buffer) {
  const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (
    manifest?.version !== 1 ||
    (manifest.wallpaper !== undefined && !isThemeImageFile(manifest.wallpaper))
  )
    throw Error("主题包版本或图片路径不受支持。");
  return {
    settings: parseWallpaperTheme(manifest.settings),
    wallpaper: manifest.wallpaper as ImageFile | undefined,
  };
}

export function themeManifest(settings: WallpaperTheme, wallpaper?: ImageFile) {
  return Buffer.from(JSON.stringify({ version: 1, settings, wallpaper }));
}

export async function validateThemeImage(bytes: Buffer): Promise<ThemeImage> {
  if (!bytes.length || bytes.length > themeImageLimit) throw Error("壁纸最大支持 6 MiB。");
  try {
    const file = imageFile(bytes);
    if (!file) throw Error("Unsupported image");
    const image = new Bun.Image(bytes);
    const { format, width, height } = await image.metadata();
    if (imageTypes[file] !== format || width < 1 || height < 1 || width * height > 17_000_000)
      throw Error("Unsupported image");
    await image.resize(1, 1).png().bytes();
    return { file, bytes };
  } catch {
    throw Error("请选择可读取的 PNG、JPEG 或 WebP 图片，尺寸需在 1700 万像素以内。");
  }
}

export function themeImageUrl({ file, bytes }: ThemeImage) {
  return `data:image/${imageTypes[file]};base64,${bytes.toString("base64")}`;
}

export async function parseThemeImageUrl(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "string" || value.length > 32 + 4 * Math.ceil(themeImageLimit / 3))
    throw Error("主题壁纸无效或过大。");
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw Error("主题壁纸无效。");
  const image = await validateThemeImage(Buffer.from(match[2]!, "base64"));
  if (imageTypes[image.file] !== match[1]) throw Error("主题壁纸格式不匹配。");
  return image;
}

export function packWallpaperTheme(settings: WallpaperTheme, image?: ThemeImage) {
  return zipSync(
    {
      "theme.json": themeManifest(settings, image?.file),
      ...(image && { [image.file]: image.bytes }),
    },
    { level: 0 },
  );
}

export async function unpackWallpaperTheme(bytes: Buffer) {
  const archive = await fromBufferPromise(bytes, { strictFileNames: true });
  const parts = new Map<string, Buffer>();
  try {
    if (archive.entryCount < 1 || archive.entryCount > 2) throw Error("主题包文件数量不符。");
    for await (const entry of archive.eachEntry()) {
      const name = entry.fileName;
      if (
        (name !== "theme.json" && !isThemeImageFile(name)) ||
        parts.has(name) ||
        entry.isEncrypted()
      )
        throw Error("主题包含有不支持的文件。");
      const limit = name === "theme.json" ? manifestLimit : themeImageLimit;
      if (entry.uncompressedSize > limit) throw Error("主题包文件过大。");
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of await archive.openReadStreamPromise(entry)) {
        length += chunk.length;
        if (length > entry.uncompressedSize) throw Error("主题包内容大小不符。");
        chunks.push(chunk);
      }
      parts.set(name, Buffer.concat(chunks, length));
    }
  } finally {
    archive.close();
  }
  const manifest = parts.get("theme.json");
  if (!manifest) throw Error("主题包缺少配置文件。");
  const { settings, wallpaper } = readThemeManifest(manifest);
  if ([...parts.keys()].some((name) => name !== "theme.json" && name !== wallpaper))
    throw Error("主题包包含未声明的素材。");
  const asset = wallpaper && parts.get(wallpaper);
  const image = asset ? await validateThemeImage(asset) : undefined;
  if (image && image.file !== wallpaper) throw Error("主题包的壁纸格式不匹配。");
  return { settings, image };
}

export const themeManifestLimit = manifestLimit;
