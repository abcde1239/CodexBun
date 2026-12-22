import type { MenuAction } from "@renderer/features/app/components/menus/ActionMenuItems";
import { menuLabels as labels } from "./locale";

// Only support already hydrated raster previews. Don't fetch remote links or use a supplied extension.
export function imageActions(
  image: HTMLImageElement | undefined,
  name: string,
  fail: (message: string) => void,
): MenuAction[] {
  const src = image?.getAttribute("src");
  const format =
    src &&
    /^data:image\/(png|jpeg|gif|webp|bmp|x-icon|avif);base64,/i.exec(src)?.[1]?.toLowerCase();
  if (!image || !format || !src) return [];
  const items: MenuAction[] = [];
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write)
    items.push({
      action: "copy",
      label: labels.copyImage,
      async run() {
        try {
          const png = await new Promise<Blob>((resolve, reject) => {
            const { naturalWidth: w, naturalHeight: h } = image;
            if (!w || !h || w * h > 16777216 || image.getAttribute("src") !== src)
              throw new Error("Invalid image dimensions or source");
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Canvas unavailable");
            context.drawImage(image, 0, 0);
            canvas.toBlob(
              (blob) => (blob ? resolve(blob) : reject(new Error("PNG conversion failed"))),
              "image/png",
            );
          });
          await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        } catch {
          fail(labels.copyFailed);
        }
      },
    });
  items.push({
    action: "save",
    label: labels.saveImage,
    run() {
      try {
        const link = document.createElement("a");
        const stem =
          name
            .split(/[\\/]/)
            .pop()
            ?.replace(/\.[^.]*$/, "")
            .replace(/[^\p{L}\p{N}_ -]/gu, "_")
            .trim()
            .slice(0, 100) || "image";
        link.download = `${stem}.${format === "x-icon" ? "ico" : format}`;
        link.href = src;
        link.click();
      } catch {
        fail(labels.saveFailed);
      }
    },
  });
  return items;
}
