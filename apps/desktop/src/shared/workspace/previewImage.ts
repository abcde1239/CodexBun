export const previewImageLimit = 8 * 1024 * 1024;
export const previewImagePath = /\.(?:png|apng|jpe?g|jfif|gif|webp|bmp|ico|avif)$/iu;

// Display-only formats. Do not broaden the attachment contract sent to the engine.
export function previewImageMime(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 32));
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/u.test(head)) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  if (
    head.startsWith("BM") &&
    bytes.length >= 26 &&
    [12, 40, 52, 56, 64, 108, 124].includes(
      new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(14, true),
    )
  )
    return "image/bmp";
  if (head.startsWith("\0\0\x01\0") && bytes.length >= 22 && (bytes[4] || bytes[5]))
    return "image/x-icon";
  if (head.slice(4, 8) === "ftyp" && ["avif", "avis"].includes(head.slice(8, 12)))
    return "image/avif";
}

export function inlinePreviewImage(url: string) {
  const prefix = /^data:image\/(png|apng|jpeg|gif|webp|bmp|x-icon|avif);base64,/u.exec(url);
  if (!prefix) return;
  const length = url.length - prefix[0].length;
  const padding = url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0;
  if (!length || length % 4 || (length / 4) * 3 - padding > previewImageLimit) return;
  if (/[^A-Za-z0-9+/]/u.test(url.slice(prefix[0].length, url.length - padding))) return;
  const bytes = Uint8Array.from(atob(url.slice(prefix[0].length, prefix[0].length + 44)), (c) =>
    c.charCodeAt(0),
  );
  if (previewImageMime(bytes) === `image/${prefix[1] === "apng" ? "png" : prefix[1]}`) return url;
}
