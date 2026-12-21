import { MAX_IMAGE_BYTES, validateImageInputs } from "@shared/composer/imageInput";

// Bound local decoding separately from the inline RPC / queue budget.
export const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;

export async function fitComposerImage(file: File, mime: string, active: () => boolean) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    const encode = (type: string, quality?: number) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
    let scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    for (let pass = 0; pass < 5 && active(); pass++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      // Prefer lossless text and transparency for screenshots.
      if (!pass && mime !== "image/jpeg") {
        const png = await encode("image/png");
        if (png?.size && png.size <= MAX_IMAGE_BYTES) return png;
        if (!active()) break;
      }
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const jpg = await encode("image/jpeg", pass ? 0.82 : 0.9);
      if (!jpg?.size) break;
      if (jpg.size <= MAX_IMAGE_BYTES) return jpg;
      scale *= Math.max(0.5, Math.min(0.9, Math.sqrt(MAX_IMAGE_BYTES / jpg.size) * 0.94));
    }
    throw new Error("Unable to fit image");
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export function validateSourceHeader(header: string, mimeType: string) {
  const head = atob(header.slice(header.indexOf(",") + 1));
  switch (mimeType) {
    case "image/webp":
      if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return;
      break;
    case "image/bmp":
      if (head.startsWith("BM")) return;
      break;
    case "image/avif":
      if (head.slice(4) === "ftypavif") return;
      break;
    default:
      validateImageInputs([header]);
      return;
  }
  throw new Error("Image signature mismatch");
}
