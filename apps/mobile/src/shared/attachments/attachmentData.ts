import { isProgramName, hasProgramHeader } from "@codexbun/presentation/executablePreview";
import {
  isMobileChatImageMimeType,
  type MobileChatAttachment,
} from "@codexbun/mobile-protocol/chats";
import { toByteArray } from "base64-js";

export function attachmentDataUrl({ name, mimeType, base64 }: MobileChatAttachment) {
  if (isProgramName(name)) return;
  return isMobileChatImageMimeType(mimeType) ? `data:${mimeType};base64,${base64}` : undefined;
}

const projectImageData = /^data:(image\/(?:png|jpeg|gif|webp|bmp));base64,([a-zA-Z0-9+/]+={0,2})$/;
export function isProjectImageDataUrl(value: unknown, mimeType?: string): value is string {
  if (typeof value !== "string" || value.length > 4 * Math.ceil((8 * 1024 * 1024) / 3) + 32)
    return false;
  const match = projectImageData.exec(value);
  return (
    !!match &&
    match[0].length === value.length &&
    (!mimeType || mimeType === match[1]) &&
    match[2].length % 4 === 0 &&
    attachmentByteLength(match[2]) <= 8 * 1024 * 1024
  );
}

export function attachmentByteLength(base64: string) {
  return (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
}

export function attachmentSizeLabel(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}

export function attachmentTextPreview({ name, mimeType, base64 }: MobileChatAttachment) {
  if (isProgramName(name)) return;
  if (!mimeType.startsWith("text/") && !/\.(?:txt|md|csv|tsv|json|xml|log)$/i.test(name)) return;
  const limit = 16 * 1024;
  const truncated = attachmentByteLength(base64) > limit;
  try {
    const bytes = toByteArray(base64.slice(0, Math.ceil(limit / 3) * 4)).subarray(0, limit);
    if (hasProgramHeader(bytes)) return;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
    if (!/\p{Cc}/u.test(text.replace(/[\t\n\r]/g, ""))) return { text, truncated };
  } catch {
    // Unsupported encodings still have file metadata.
  }
}
