export const MAX_IMAGES = 2;
export const MAX_IMAGE_BYTES = 512 * 1024;

const png = "data:image/png;base64,";
const jpeg = "data:image/jpeg;base64,";
const maxEncoded = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function isInlineImage(url: unknown): url is string {
  if (typeof url !== "string" || url.length > jpeg.length + maxEncoded) return false;
  const prefix = url.startsWith(png) ? png : url.startsWith(jpeg) ? jpeg : undefined;
  if (!prefix) return false;
  const size = url.length - prefix.length;
  if (!size || size % 4 !== 0 || size > maxEncoded) return false;
  const pad = url.endsWith("==") ? 2 : url.endsWith("=") ? 1 : 0;
  if ((size / 4) * 3 - pad > MAX_IMAGE_BYTES) return false;

  // Check alphabet and unused padding bits; permissive base64 decoders accept aliases.
  const end = url.length - pad;
  if (/[^A-Za-z0-9+/]/u.test(url.slice(prefix.length, end))) return false;
  const last = alphabet.indexOf(url.charAt(end - 1));
  if ((pad === 2 && (last & 15) !== 0) || (pad === 1 && (last & 3) !== 0)) return false;

  // Only decode the signature, never the entire attachment.
  const head = atob(url.slice(prefix.length, prefix.length + 12));
  return head.startsWith(prefix === png ? "\x89PNG\r\n\x1a\n" : "\xff\xd8\xff");
}

export function validateImageInputs(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_IMAGES)
    throw new Error(`Expected an array of at most ${MAX_IMAGES} images`);
  const images: string[] = [];
  for (const url of value) {
    if (!isInlineImage(url))
      throw new Error("Expected an inline PNG or JPEG image of at most 512 KiB");
    images.push(url);
  }
  return images;
}
