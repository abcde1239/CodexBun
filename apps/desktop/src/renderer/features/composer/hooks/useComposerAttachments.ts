import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_IMAGE_BYTES, MAX_IMAGES, validateImageInputs } from "@shared/composer/imageInput";
import {
  isAttachmentName,
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_FILE_ATTACHMENTS,
  MAX_FILE_ATTACHMENTS_TOTAL_BYTES,
  validateFileAttachments,
  type ComposerFileAttachment,
} from "@shared/composer/attachmentInput";

export type ComposerImage = { id: string; name: string; url: string };
type ComposerFile = { id: string; file: ComposerFileAttachment; size: number };
type Attachment = ComposerImage | ComposerFile;
type Capacity = { images: number; files: number; bytes: number };
const isImage = (entry: Attachment): entry is ComposerImage => "url" in entry;

function readUrl(reader: FileReader, file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("无法读取附件"));
    };
    reader.onerror = reader.onabort = () => reject(new Error("无法读取附件"));
    reader.readAsDataURL(file);
  });
}

export function useComposerAttachments() {
  const [items, setItems] = useState<Attachment[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const current = useRef<Attachment[]>([]);
  const pending = useRef(new Map<FileReader, Capacity>());
  const nextId = useRef(0);
  const mounted = useRef(true);

  const cancelReads = useCallback(() => {
    const readers = [...pending.current.keys()];
    pending.current.clear();
    for (const reader of readers) reader.abort();
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelReads();
    };
  }, [cancelReads]);

  const clear = useCallback(() => {
    cancelReads();
    current.current = [];
    setItems([]);
    setReading(false);
    setError("");
  }, [cancelReads]);

  const consume = useCallback((submitted: readonly Attachment[]) => {
    if (!mounted.current) return;
    // Only consume accepted attachments; preserve ones added while verification was pending.
    const ids = new Set(submitted.map(({ id }) => id));
    current.current = current.current.filter(({ id }) => !ids.has(id));
    setItems(current.current);
  }, []);

  const remove = useCallback((id: string) => {
    current.current = current.current.filter((item) => item.id !== id);
    setItems(current.current);
    setError("");
  }, []);

  const add = useCallback(async (files: File[]) => {
    if (!mounted.current || !files.length) return;
    const batch = files.map((file) => {
      const inferredImage = /\.png$/iu.test(file.name)
        ? "image/png"
        : /\.jpe?g$/iu.test(file.name)
          ? "image/jpeg"
          : undefined;
      const mimeType = file.type || inferredImage || "application/octet-stream";
      const image =
        mimeType.startsWith("image/") ||
        Boolean(inferredImage) ||
        /\.(?:heic|heif|webp|gif|bmp|tiff?|avif|svg)$/iu.test(file.name);
      return { file, mimeType, image };
    });
    const capacity = { images: 0, files: 0, bytes: 0 };
    for (const { file, image, mimeType } of batch) {
      if (image && mimeType !== "image/png" && mimeType !== "image/jpeg") {
        setError(`「${file.name}」的图片格式不受支持，请另存为 PNG 或 JPEG 后重试。`);
        return;
      }
      if (image && !file.size) {
        setError(`「${file.name}」是空图片，请选择其他图片。`);
        return;
      }
      if (image && file.size > MAX_IMAGE_BYTES) {
        setError(
          `「${file.name}」超过图片上限 ${MAX_IMAGE_BYTES / 1024} KiB，请缩小图片或压缩后重试。`,
        );
        return;
      }
      if (!image && !isAttachmentName(file.name)) {
        setError("文件名无法作为附件使用，请重命名后重试。");
        return;
      }
      if (!image && file.size > MAX_FILE_ATTACHMENT_BYTES) {
        setError(
          `「${file.name}」超出单个文件 ${MAX_FILE_ATTACHMENT_BYTES / 1024 ** 2} MiB 的上限。`,
        );
        return;
      }
      if (image) capacity.images++;
      else {
        capacity.files++;
        capacity.bytes += file.size;
      }
    }
    const total = { ...capacity };
    for (const entry of current.current) {
      if (isImage(entry)) total.images++;
      else {
        total.files++;
        total.bytes += entry.size;
      }
    }
    for (const reserved of pending.current.values()) {
      total.images += reserved.images;
      total.files += reserved.files;
      total.bytes += reserved.bytes;
    }
    if (
      total.images > MAX_IMAGES ||
      total.files > MAX_FILE_ATTACHMENTS ||
      total.bytes > MAX_FILE_ATTACHMENTS_TOTAL_BYTES
    ) {
      setError(
        `每条消息最多添加 ${MAX_IMAGES} 张图片和 ${MAX_FILE_ATTACHMENTS} 个文件，普通文件合计不能超过 ${MAX_FILE_ATTACHMENTS_TOTAL_BYTES / 1024 ** 2} MiB。`,
      );
      return;
    }

    const reader = new FileReader();
    pending.current.set(reader, capacity);
    const ordered = batch.map((entry) => ({ ...entry, id: String(nextId.current++) }));
    setReading(true);
    setError("");
    try {
      const added: Attachment[] = [];
      for (const { file, image, id, mimeType } of ordered) {
        const url = await readUrl(reader, file);
        if (!pending.current.has(reader)) return;
        const base64 = url.slice(url.indexOf(",") + 1);
        if (image) added.push({ id, name: file.name, url: `data:${mimeType};base64,${base64}` });
        else {
          const [attachment] = validateFileAttachments([{ name: file.name, mimeType, base64 }]);
          added.push({ id, file: attachment, size: file.size });
        }
      }
      // The shared validator owns the MIME allowlist and matching byte signatures.
      validateImageInputs(added.filter(isImage).map((image) => image.url));
      // Merge with the live draft, not the snapshot from before the first await.
      current.current = [...current.current, ...added].sort((a, b) => Number(a.id) - Number(b.id));
      setItems(current.current);
    } catch {
      if (pending.current.has(reader)) {
        setError("无法读取该批附件，请检查文件是否可用、图片是否为有效的 PNG 或 JPEG，然后重试。");
      }
    } finally {
      if (pending.current.delete(reader)) setReading(pending.current.size > 0);
    }
  }, []);

  const images = items.filter(isImage);
  const files = items.filter((entry): entry is ComposerFile => !isImage(entry));
  return { items, images, files, reading, error, add, remove, clear, consume };
}
