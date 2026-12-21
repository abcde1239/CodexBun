import { discardDraftUpload, stageFile } from "@renderer/services/conversations/stageFile";
import { chunkBytes } from "@shared/composer/attachmentInput";
import { isProgramName } from "@codexbun/presentation/executablePreview";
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

import { fitComposerImage, MAX_SOURCE_IMAGE_BYTES, validateSourceHeader } from "./fitComposerImage";

export type ComposerImage = { id: string; name: string; url: string };
type ComposerFile = { id: string; file: ComposerFileAttachment; size: number };
type Attachment = ComposerImage | ComposerFile;
type Capacity = { images: number; files: number; bytes: number };
const isImage = (entry: Attachment): entry is ComposerImage => "url" in entry;

function readUrl(reader: FileReader, file: Blob): Promise<string> {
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
  const [hidden, setHidden] = useState<ReadonlySet<string>>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const dismissError = useCallback(() => setError(""), []);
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
    setHidden(undefined);
    setReading(false);
    setError("");
  }, [cancelReads]);

  // Reserve capacity until acceptance, without copying attachment payloads.
  function stage(submitted: readonly Attachment[]) {
    const ids = new Set(submitted.map(({ id }) => id));
    if (ids.size) setHidden(ids);
    return (accepted: boolean) => {
      if (!ids.size || !mounted.current) return;
      if (accepted) {
        current.current = current.current.filter(({ id }) => !ids.has(id));
        setItems(current.current);
      }
      setHidden((active) => (active === ids ? undefined : active));
    };
  }

  const remove = useCallback((id: string) => {
    const removed = current.current.find((item) => item.id === id);
    if (removed && !isImage(removed) && removed.file.upload)
      void discardDraftUpload(removed.file.upload.id);
    current.current = current.current.filter((item) => item.id !== id);
    setItems(current.current);
    setError("");
  }, []);

  const add = useCallback(async (files: File[]) => {
    if (!mounted.current || !files.length) return;
    const capacity = { images: 0, files: 0, bytes: 0 };
    const reader = new FileReader();
    pending.current.set(reader, capacity);
    const firstId = nextId.current;
    nextId.current += files.length;
    setReading(true);
    setError("");
    const added: Attachment[] = [];
    let rejected = 0;
    let reason = "";
    function skip(message: string) {
      rejected++;
      reason ||= message;
    }
    try {
      for (const [index, file] of files.entries()) {
        const id = String(firstId + index);
        const ext = file.name.split(".").pop()?.toLowerCase();
        const inferred =
          ext && /\.(png|jpe?g|webp|bmp|avif)$/iu.test(file.name)
            ? `image/${ext === "jpg" ? "jpeg" : ext}`
            : undefined;
        const mimeType =
          (!file.type || file.type === "application/octet-stream" ? inferred : file.type) ||
          "application/octet-stream";
        const image =
          (!isProgramName(file.name) && mimeType.startsWith("image/")) ||
          !!inferred ||
          /\.(heic|heif|gif|tiff?|svg)$/iu.test(file.name);
        const convert = image && mimeType !== "image/png" && mimeType !== "image/jpeg";
        if (convert && !["image/webp", "image/bmp", "image/avif"].includes(mimeType)) {
          skip(`「${file.name}」的图片格式不受支持，请另存为 PNG 或 JPEG 后重试。`);
          continue;
        }
        if (image && (!file.size || file.size > MAX_SOURCE_IMAGE_BYTES)) {
          skip(file.size ? "图片过大，请选择不超过 20 MiB 的图片。" : `「${file.name}」是空图片。`);
          continue;
        }
        if (!image && !isAttachmentName(file.name)) {
          skip("文件名无法作为附件使用，请重命名后重试。");
          continue;
        }
        if (!image && file.size > MAX_FILE_ATTACHMENT_BYTES) {
          skip(
            `「${file.name}」超出单个文件 ${MAX_FILE_ATTACHMENT_BYTES / 1024 ** 2} MiB 的上限。`,
          );
          continue;
        }
        // Recompute after each await: other batches may have finished or been removed.
        const total = { images: 0, files: 0, bytes: 0 };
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
          image
            ? total.images >= MAX_IMAGES
            : total.files >= MAX_FILE_ATTACHMENTS ||
              total.bytes + file.size > MAX_FILE_ATTACHMENTS_TOTAL_BYTES
        ) {
          skip(
            image
              ? `每条消息最多添加 ${MAX_IMAGES} 张图片。`
              : `每条消息最多添加 ${MAX_FILE_ATTACHMENTS} 个文件，合计不超过 ${MAX_FILE_ATTACHMENTS_TOTAL_BYTES / 1024 ** 2} MiB。`,
          );
          continue;
        }
        if (image) capacity.images++;
        else {
          capacity.files++;
          capacity.bytes += file.size;
        }
        try {
          if (!image && file.size > chunkBytes) {
            const attachment = await stageFile(
              file,
              mimeType,
              (blob) => readUrl(reader, blob),
              () => pending.current.has(reader),
            );
            if (!pending.current.has(reader)) return;
            added.push({ id, file: attachment, size: file.size });
            continue;
          }
          let source: Blob = file;
          if (image && (convert || file.size > MAX_IMAGE_BYTES)) {
            if (typeof createImageBitmap !== "function")
              throw new Error("Image decoder unavailable");
            const header = await readUrl(reader, file.slice(0, 12, mimeType));
            if (!pending.current.has(reader)) return;
            validateSourceHeader(header, mimeType);
            source = await fitComposerImage(file, mimeType, () => pending.current.has(reader));
            if (!pending.current.has(reader)) return;
          }
          const url = await readUrl(reader, source);
          if (!pending.current.has(reader)) return;
          const base64 = url.slice(url.indexOf(",") + 1);
          if (image) {
            const [validated] = validateImageInputs([
              `data:${source === file ? mimeType : source.type};base64,${base64}`,
            ]);
            added.push({ id, name: file.name, url: validated });
          } else {
            const [attachment] = validateFileAttachments([{ name: file.name, mimeType, base64 }]);
            added.push({ id, file: attachment, size: file.size });
          }
        } catch {
          if (!pending.current.has(reader)) return;
          if (image) capacity.images--;
          else {
            capacity.files--;
            capacity.bytes -= file.size;
          }
          skip(`无法添加「${file.name}」，请检查文件或图片格式。`);
        }
      }
      if (added.length) {
        current.current = [...current.current, ...added].sort(
          (a, b) => Number(a.id) - Number(b.id),
        );
        setItems(current.current);
      }
      if (rejected)
        setError(
          files.length === 1 ? reason : `已添加 ${added.length} 项，跳过 ${rejected} 项。${reason}`,
        );
    } finally {
      if (!pending.current.has(reader))
        for (const entry of added)
          if (!isImage(entry) && entry.file.upload) void discardDraftUpload(entry.file.upload.id);
      if (pending.current.delete(reader)) setReading(pending.current.size > 0);
    }
  }, []);

  const reveal = () => setHidden(undefined);
  const visible = hidden ? items.filter(({ id }) => !hidden.has(id)) : items;
  const images = visible.filter(isImage);
  const files = visible.filter((entry): entry is ComposerFile => !isImage(entry));
  return {
    items: visible,
    hasStoredItems: items.length > 0,
    images,
    files,
    reading,
    error,
    dismissError,
    add,
    remove,
    clear,
    stage,
    reveal,
  };
}
