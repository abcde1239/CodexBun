import { createHmac, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { relative, resolve, sep } from "node:path";
import type { ViewedImageRequest } from "@shared/conversation/conversation.ts";
import { isProjectFileLabel, readProjectFilePreview } from "../../platform/files/projectFiles.ts";

// Bind the path to a specific engine item without retaining a path cache or loading image bytes
// for every collapsed tool. Reopening a thread issues fresh receipts from its imageView items.
const key = randomBytes(32);
export function viewedImageReceipt(
  cwd: string,
  { threadId, turnId, itemId }: Pick<ViewedImageRequest, "threadId" | "turnId" | "itemId">,
  path: string,
) {
  return createHmac("sha256", key)
    .update(JSON.stringify([cwd, threadId, turnId, itemId, path]))
    .digest("hex");
}

export async function readViewedImage(cwd: string, request: ViewedImageRequest) {
  const { path, receipt } = request;
  if (
    typeof path !== "string" ||
    !/\.(png|jpe?g|gif|webp|bmp)$/i.test(path) ||
    receipt !== viewedImageReceipt(cwd, request, path) ||
    /^[\\/]{2}/.test(path) ||
    path.split(/[\\/]/).includes("..")
  )
    throw new Error("图片不可预览。");
  const file = resolve(cwd, path);
  for (const root of [cwd, tmpdir()]) {
    const label = relative(root, file).split(sep).join("/");
    if (!isProjectFileLabel(label)) continue;
    const preview = await readProjectFilePreview(root, label);
    if ("imageUrl" in preview) return { url: preview.imageUrl };
    break;
  }
  throw new Error("图片不可预览。");
}
