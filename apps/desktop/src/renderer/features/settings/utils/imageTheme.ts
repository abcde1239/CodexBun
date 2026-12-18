import { imagePalette } from "@shared/app/imageTheme";

export async function sampleThemeImage(url: string) {
  const image = new Image();
  image.src = url;
  await image.decode().catch(() => {
    throw Error("无法解码这张图片，请重新选择。");
  });
  if (image.naturalWidth * image.naturalHeight > 17_000_000)
    throw Error("请选择 1700 万像素以内的图片。");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 96 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("无法读取图片色彩。");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return imagePalette(ctx.getImageData(0, 0, canvas.width, canvas.height).data);
}
