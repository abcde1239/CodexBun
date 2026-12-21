import { fromByteArray } from "base64-js";
import { getImageAsync } from "expo-clipboard";
import { getDocumentAsync, type DocumentPickerAsset } from "expo-document-picker";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import {
  isMobileChatAttachments,
  isMobileChatImageMimeType,
  mobileChatAttachmentMaxCount,
  mobileChatAttachmentMaxFileBytes,
  mobileChatAttachmentMaxFilesBytes,
  mobileChatAttachmentMaxImageBytes,
  mobileChatAttachmentMaxImages,
  type MobileChatAttachment,
} from "@codexbun/mobile-protocol/chats";
import { attachmentByteLength } from "../../shared/attachments/attachmentData";
import { composerMessages } from "./composer.messages";

const imageSourceLimit = 24 * 1024 * 1024;

function mimeFor({ name, mimeType }: DocumentPickerAsset) {
  const mime = mimeType?.split(";", 1)[0].trim().toLowerCase();
  if (mime === "image/jpg") return "image/jpeg";
  if (mime && mime !== "application/octet-stream") return mime;
  if (/\.png$/i.test(name)) return "image/png";
  if (/\.jpe?g$/i.test(name)) return "image/jpeg";
  if (/\.heic$/i.test(name)) return "image/heic";
  if (/\.heif$/i.test(name)) return "image/heif";
  return "application/octet-stream";
}

function isHeifImageMimeType(mimeType: string) {
  return mimeType === "image/heic" || mimeType === "image/heif";
}

async function boundedBase64(file: File, limit: number) {
  const reader = file.readableStream().getReader();
  let bytes = new Uint8Array(Math.min(limit, 64 * 1024));
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return fromByteArray(bytes.subarray(0, length));
      if (length + value.length > limit) throw new Error(composerMessages.fileTooLarge);
      if (length + value.length > bytes.length) {
        const next = new Uint8Array(
          Math.min(limit, Math.max(bytes.length * 2, length + value.length)),
        );
        next.set(bytes);
        bytes = next;
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function jpegAttachment(uri: string, name: string): Promise<MobileChatAttachment> {
  const context = ImageManipulator.manipulate(uri, { maxWidth: 1600, maxHeight: 1600 });
  try {
    const image = await context.renderAsync();
    try {
      for (const compress of [0.82, 0.62, 0.42]) {
        const saved = await image.saveAsync({ compress, format: SaveFormat.JPEG });
        const jpeg = new File(saved.uri);
        try {
          if (jpeg.size > 0 && jpeg.size <= mobileChatAttachmentMaxImageBytes) {
            return {
              name:
                name
                  .replace(/\.[^.]+$/, "")
                  .slice(0, 156)
                  .trimEnd() + ".jpg",
              mimeType: "image/jpeg",
              base64: await boundedBase64(jpeg, mobileChatAttachmentMaxImageBytes),
            };
          }
        } finally {
          if (jpeg.exists) jpeg.delete();
        }
      }
    } finally {
      image.release();
    }
  } finally {
    context.release();
  }
  throw new Error(composerMessages.compressedImageTooLarge);
}

async function readAttachment(asset: DocumentPickerAsset, mimeType: string, fileBudget: number) {
  if (!/^(?:content|file):\/\//.test(asset.uri))
    throw new Error(composerMessages.selectedFileUnreadable);
  const file = new File(asset.uri);
  const name = asset.name
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "_")
    .slice(0, 160)
    .trim()
    .replace(/[. ]+$/, "");
  const size = file.size || asset.size || 0;
  const image = isMobileChatImageMimeType(mimeType);
  const heif = isHeifImageMimeType(mimeType);
  // The native decoder opens the URI directly, bypassing the bounded stream below.
  if (heif && (!Number.isSafeInteger(size) || size <= 0))
    throw new Error(composerMessages.selectedFileUnreadable);
  if (heif || (image && size > mobileChatAttachmentMaxImageBytes)) {
    if (size > imageSourceLimit) throw new Error(composerMessages.originalImageTooLarge);
    return jpegAttachment(file.uri, name);
  }
  const limit = image
    ? mobileChatAttachmentMaxImageBytes
    : Math.min(fileBudget, mobileChatAttachmentMaxFileBytes);
  if (size && size > limit) throw new Error(composerMessages.fileBudgetExceeded);
  const base64 = await boundedBase64(file, limit);
  if (mimeType.startsWith("image/") && !base64) throw new Error(composerMessages.emptyImage);
  return { name, mimeType, base64 };
}

export async function pickComposerAttachments(current: MobileChatAttachment[]) {
  const picked = await getDocumentAsync({ multiple: true, copyToCacheDirectory: false });
  if (picked.canceled) return { items: current };
  const items = [...current];
  let warning: string | undefined;
  for (const asset of picked.assets) {
    if (items.length >= mobileChatAttachmentMaxCount) {
      warning = composerMessages.attachmentLimit;
      break;
    }
    const mimeType = mimeFor(asset);
    const images = items.filter((item) => isMobileChatImageMimeType(item.mimeType));
    if (
      (isMobileChatImageMimeType(mimeType) || isHeifImageMimeType(mimeType)) &&
      images.length >= mobileChatAttachmentMaxImages
    ) {
      warning ??= composerMessages.imageLimit;
      continue;
    }
    const used = items.reduce(
      (sum, item) =>
        isMobileChatImageMimeType(item.mimeType) ? sum : sum + attachmentByteLength(item.base64),
      0,
    );
    try {
      const item = await readAttachment(asset, mimeType, mobileChatAttachmentMaxFilesBytes - used);
      if (!isMobileChatAttachments([...items, item]))
        throw new Error(composerMessages.invalidAttachment);
      if (!items.some((existing) => existing.name === item.name && existing.base64 === item.base64))
        items.push(item);
    } catch (error) {
      warning ??=
        error instanceof Error ? error.message : composerMessages.selectedAttachmentUnreadable;
    }
  }
  return { items, warning };
}

export async function pasteComposerImage(current: MobileChatAttachment[]) {
  if (current.length >= mobileChatAttachmentMaxCount)
    return { items: current, warning: composerMessages.attachmentLimit };
  if (
    current.filter((item) => isMobileChatImageMimeType(item.mimeType)).length >=
    mobileChatAttachmentMaxImages
  )
    return { items: current, warning: composerMessages.imageLimit };
  const image = await getImageAsync({ format: "jpeg", jpegQuality: 0.74 });
  const prefix = "data:image/jpeg;base64,";
  if (!image?.data.startsWith(prefix))
    return { items: current, warning: composerMessages.clipboardEmpty };
  // Android's clipboard encoder wraps Base64 lines.
  const base64 = image.data.slice(prefix.length).replace(/\s/g, "");
  const bytes = attachmentByteLength(base64);
  if (bytes > imageSourceLimit)
    return { items: current, warning: composerMessages.clipboardImageTooLarge };
  // This filename is sent with the attachment.
  const name = "剪贴板图片.jpg";
  const attachment =
    bytes > mobileChatAttachmentMaxImageBytes
      ? await jpegAttachment(prefix + base64, name)
      : { name, mimeType: "image/jpeg", base64 };
  if (!isMobileChatAttachments([...current, attachment]))
    return { items: current, warning: composerMessages.clipboardImageInvalid };
  if (current.some((item) => item.base64 === attachment.base64 && item.mimeType === "image/jpeg"))
    return { items: current };
  return { items: [...current, attachment] };
}
