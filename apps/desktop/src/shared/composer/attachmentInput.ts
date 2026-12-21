export const MAX_FILE_ATTACHMENTS = 20;
export const MAX_FILE_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_FILE_ATTACHMENTS_TOTAL_BYTES = 200 * 1024 * 1024;

export const previewDocumentName = /\.(?:pdf|docx|xlsx|pptx)$/i;

export type ComposerFileAttachment = {
  name: string;
  mimeType: string;
  base64: string;
  upload?: { id: string; size: number; digest: string };
};
export type AttachmentChunk = {
  id?: string;
  offset: number;
  size: number;
  chunk: string;
  cancel?: boolean;
};
export type AttachmentAck = { id: string; offset: number; digest?: string };
export const chunkBytes = 192 * 1024;
export function isUploadId(id: unknown): id is string {
  return typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
}
// Describes what was prepared for the turn, not what the model accessed.
export type AttachmentPreparation =
  | { kind: "body" | "reference" | "unavailable" }
  | { kind: "excerpt"; range: import("../workspace/projectFiles").DocumentRange };
export type FileAttachmentDisplay = {
  name: string;
  index: number;
  // When set, index is only a display key, not an address in turn history.
  historyIndexUnconfirmed?: true;
  messageIndex?: number;
  preparation?: AttachmentPreparation;
};

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const maxEncoded = 4 * Math.ceil((8 * 1024 ** 2) / 3);

export function isAttachmentName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 255 &&
    value === value.trim() &&
    value !== "." &&
    value !== ".." &&
    !/[\\/:\p{Cc}\p{Cf}]/u.test(value)
  );
}

function decodedSize(value: unknown): number {
  if (typeof value !== "string" || value.length > maxEncoded || value.length % 4) return -1;
  if (value.length === 0) return 0;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const end = value.length - padding;
  if (/[^A-Za-z0-9+/]/u.test(value.slice(0, end))) return -1;
  const last = alphabet.indexOf(value.charAt(end - 1));
  if ((padding === 2 && (last & 15) !== 0) || (padding === 1 && (last & 3) !== 0)) return -1;
  return (value.length / 4) * 3 - padding;
}

export function validateFileAttachments(value: unknown): ComposerFileAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_FILE_ATTACHMENTS)
    throw new Error("每条消息最多添加 20 个文件附件。");
  const files: ComposerFileAttachment[] = [];
  let total = 0;
  for (const file of value as unknown[]) {
    if (
      !file ||
      typeof file !== "object" ||
      !("name" in file) ||
      !("mimeType" in file) ||
      !("base64" in file) ||
      !Object.hasOwn(file, "name") ||
      !Object.hasOwn(file, "mimeType") ||
      !Object.hasOwn(file, "base64") ||
      Object.keys(file).length !== (Object.hasOwn(file, "upload") ? 4 : 3) ||
      !isAttachmentName(file.name) ||
      typeof file.mimeType !== "string" ||
      file.mimeType.length > 127 ||
      !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(
        file.mimeType || "application/octet-stream",
      )
    )
      throw new Error("文件附件格式无效。");
    const inline = decodedSize(file.base64);
    const ref = "upload" in file ? file.upload : undefined;
    let upload: ComposerFileAttachment["upload"];
    if ("upload" in file) {
      if (
        !ref ||
        typeof ref !== "object" ||
        Object.keys(ref).length !== 3 ||
        !("id" in ref) ||
        !isUploadId(ref.id) ||
        !("size" in ref) ||
        typeof ref.size !== "number" ||
        !Number.isSafeInteger(ref.size) ||
        ref.size <= chunkBytes ||
        !("digest" in ref) ||
        typeof ref.digest !== "string" ||
        !/^[a-f0-9]{64}$/.test(ref.digest) ||
        inline !== 0
      )
        throw Error("附件引用无效。");
      upload = { id: ref.id, size: ref.size, digest: ref.digest };
    }
    const size = upload?.size ?? inline;
    if (typeof file.base64 !== "string" || size < 0 || size > MAX_FILE_ATTACHMENT_BYTES)
      throw new Error("文件附件编码无效或超过 100 MiB。");
    total += size;
    if (total > MAX_FILE_ATTACHMENTS_TOTAL_BYTES) throw new Error("文件附件合计不能超过 200 MiB。");
    files.push({
      name: file.name,
      mimeType: file.mimeType || "application/octet-stream",
      base64: file.base64,
      ...(upload && { upload }),
    });
  }
  return files;
}
