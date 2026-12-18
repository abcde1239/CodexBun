import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import type { ResourceLabel, ResourcePresentation } from "@shared/resources/resourceLabels.ts";
import { readPluginMentionId } from "./pluginMention.ts";

const mime = new Map([
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
]);
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function matchesImageType(type: string, bytes: Buffer) {
  switch (type) {
    case "image/png":
      return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    case "image/jpeg":
      return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/webp":
      return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    case "image/svg+xml":
      return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?:\s|>)/iu.test(
        bytes.toString("utf8", 0, 2048),
      );
    default:
      return false;
  }
}

async function localIcon(file: unknown, roots: string[]) {
  if (typeof file !== "string" || !isAbsolute(file)) return;
  const type = mime.get(extname(file).toLowerCase());
  if (!type) return;
  const canonical = await realpath(file);
  const allowed = await Promise.all(
    roots.map(async (root) => {
      const base = await realpath(root).catch(() => undefined);
      if (!base) return false;
      const tail = relative(base, canonical);
      return !!tail && !isAbsolute(tail) && !tail.split(sep).includes("..");
    }),
  );
  if (!allowed.includes(true)) return;
  const handle = await open(canonical, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > 192 * 1024) return;
    const bytes = Buffer.alloc(info.size);
    if ((await handle.read(bytes)).bytesRead !== bytes.length) return;
    if (!matchesImageType(type, bytes)) return;
    return `data:${type};base64,${bytes.toString("base64")}`;
  } finally {
    await handle.close();
  }
}

export async function readResourcePresentation(
  resource: Pick<ResourceLabel, "kind"> & { path: string },
  item: Record<string, unknown>,
): Promise<ResourcePresentation | undefined> {
  const meta = record(item.interface);
  const shortDescription =
    resource.kind === "plugins" && typeof meta.shortDescription === "string"
      ? meta.shortDescription
          .replace(/[\p{Cc}\p{Default_Ignorable_Code_Point}]+/gu, " ")
          .trim()
          .slice(0, 240)
      : undefined;
  const displayName =
    typeof meta.displayName === "string" &&
    meta.displayName.length <= 96 &&
    meta.displayName.trim() &&
    !/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(meta.displayName)
      ? meta.displayName.trim()
      : undefined;
  const roots: string[] = [];
  if (resource.kind === "skills") roots.push(dirname(resource.path));
  if (resource.kind === "plugins") {
    const parts = readPluginMentionId(resource.path)?.split("@");
    if (parts)
      roots.push(
        join(
          process.env.CODEX_HOME ?? join(homedir(), ".codex"),
          "plugins",
          "cache",
          parts[1],
          parts[0],
        ),
      );
    const source = record(item.source);
    if (source.type === "local" && typeof source.path === "string" && isAbsolute(source.path))
      roots.push(source.path);
  }
  let icon: string | undefined;
  for (const file of [meta.composerIcon, meta.iconSmall, meta.logo, meta.iconLarge]) {
    if (file && roots.length) icon = await localIcon(file, roots).catch(() => undefined);
    if (icon) break;
  }
  if (!icon) {
    for (const url of [
      meta.composerIconUrl,
      meta.iconSmallUrl,
      meta.logoUrl,
      meta.iconLargeUrl,
      item.logoUrl,
    ]) {
      if (typeof url !== "string" || url.length > 2048 || !URL.canParse(url)) continue;
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        icon = parsed.href;
        break;
      }
    }
  }
  if (icon || displayName || shortDescription)
    return {
      ...(icon && { icon }),
      ...(displayName && { displayName }),
      ...(shortDescription && { shortDescription }),
    };
}
