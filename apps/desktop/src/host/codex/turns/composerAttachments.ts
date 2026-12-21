import { copyUpload } from "../../platform/files/attachmentSpool.ts";
import { composerAttachmentOwner } from "./attachmentOwner.ts";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { limitText } from "../../platform/files/documentPreview.ts";
import { projectFileErrors, type DocumentRange } from "@shared/workspace/projectFiles.ts";
import { dirname, extname, isAbsolute, join, relative } from "node:path";
import {
  isAttachmentName,
  MAX_FILE_ATTACHMENTS,
  previewDocumentName,
  type AttachmentPreparation,
  type ComposerFileAttachment,
  type FileAttachmentDisplay,
} from "@shared/composer/attachmentInput.ts";

import { attachmentPreparation, incompleteDocumentNote } from "./attachmentPreparation.ts";

const header =
  "\n\nFiles attached by the user. Each record contains file data as text or a local copy path:\n";
const marker = "CodexBun file attachments";
const maxInlineFile = 8 * 1024;
const maxInlineTotal = 16 * 1024;
// Preserve the original attachment bytes when inlining UTF-8 into the turn.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const plainTextName =
  /\.(?:txt|md|markdown|csv|tsv|json|jsonl|xml|ya?ml|toml|log|ini|cfg|sql|m?[jt]sx?|css|html?|py|rs|go|java|c|cpp|h|sh|ps1|bat)$/iu;
type TextElement = { byteRange: { start: number; end: number }; placeholder: string };

export const composerAttachmentHistoryPath = new WeakMap<FileAttachmentDisplay, string>();
export const composerAttachmentHistoryText = new WeakMap<FileAttachmentDisplay, string>();

class ComposerAttachmentStageError extends Error {
  constructor() {
    super("无法保存附件副本，消息未发送。");
  }
}

export async function stageComposerAttachments(
  directory: string | undefined,
  cwd: string,
  threadId: string,
  attachments: ComposerFileAttachment[],
) {
  if (!attachments.length) return;
  let batch: string | undefined;
  try {
    const lines: string[] = [];
    const preparedFiles: FileAttachmentDisplay[] = [];
    function addRecord(
      record: Parameters<typeof attachmentPreparation>[0] & {
        path?: string;
      },
      source?: { documentText: string },
    ) {
      lines.push(JSON.stringify(record));
      const preparation = attachmentPreparation(record, source);
      preparedFiles.push({ name: record.name, index: preparedFiles.length, preparation });
    }
    let inlineRemaining = maxInlineTotal;
    for (const [index, { name, base64, upload }] of attachments.entries()) {
      const bytes = Buffer.from(base64, "base64");
      const text =
        upload || previewDocumentName.test(name)
          ? undefined
          : inlineFileText(bytes, inlineRemaining);
      if (text !== undefined) {
        inlineRemaining -= bytes.length;
        addRecord({ name, text });
        continue;
      }
      if (!directory) throw new ComposerAttachmentStageError();
      batch ??= await createBatch(directory, cwd, threadId);
      const extension = extname(name);
      const path = join(
        batch,
        `${index + 1}${/^\.[a-z0-9]{1,16}$/i.test(extension) ? extension : ""}`,
      );
      if (upload) await copyUpload(upload, path, join(dirname(directory), "attachment-spool"));
      else await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      if (previewDocumentName.test(name) && inlineRemaining > 0) {
        const kind = extension.slice(1).toLowerCase() as DocumentRange["kind"];
        const range: DocumentRange = kind === "xlsx" ? { kind, sheet: 1 } : { kind, page: 1 };
        try {
          const { readStagedDocumentPreview } = await import("./stagedDocument.ts");
          const { text: documentText, documentPage } = await readStagedDocumentPreview(
            directory,
            cwd,
            threadId,
            path,
            name,
            range,
          );
          const { text: documentExcerpt, truncated } = limitText(
            documentText,
            Math.min(maxInlineFile, inlineRemaining),
          );
          inlineRemaining -= Buffer.byteLength(documentExcerpt);
          const incomplete =
            truncated ||
            documentPage?.truncated ||
            (documentPage?.kind === "xlsx"
              ? documentPage.sheetNames.length > 1 ||
                documentPage.hasMoreRows ||
                documentPage.hasMoreColumns
              : documentPage !== undefined && documentPage.pageCount > 1);
          addRecord(
            {
              name,
              path,
              documentExcerpt,
              documentExcerptRange: range,
              ...(incomplete && { documentNote: incompleteDocumentNote }),
            },
            { documentText },
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : undefined;
          const previewError =
            Object.values(projectFileErrors).find((value) => value === message) ??
            "无法提取此文档的文字。";
          addRecord({ name, path, previewError });
        }
      } else addRecord({ name, path });
    }
    const appendix = header + lines.join("\n");
    return {
      preparedFiles,
      append(text: string, textElements: TextElement[]) {
        return {
          text: text + appendix,
          textElements: [
            ...textElements,
            {
              byteRange: {
                start: Buffer.byteLength(text),
                end: Buffer.byteLength(text + appendix),
              },
              placeholder: marker,
            },
          ],
        };
      },
      discard: () => discardBatch(batch),
    };
  } catch {
    await discardBatch(batch);
    throw new ComposerAttachmentStageError();
  }
}

function inlineFileText(bytes: Buffer, remaining: number) {
  if (bytes.length > maxInlineFile || bytes.length > remaining) return;
  if (bytes.some((byte) => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127))
    return;
  try {
    return decoder.decode(bytes);
  } catch {
    // A binary file is presented as a local copy.
  }
}

async function createBatch(directory: string, cwd: string, threadId: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (!(await lstat(directory)).isDirectory()) throw new ComposerAttachmentStageError();
  const root = await realpath(directory);
  const ownerId = composerAttachmentOwner(cwd, threadId);
  const owner = join(root, ownerId);
  await mkdir(owner, { recursive: true, mode: 0o700 });
  if (!(await lstat(owner)).isDirectory() || relative(owner, await realpath(owner)) !== "")
    throw new ComposerAttachmentStageError();
  return mkdtemp(join(owner, "files-"));
}

async function discardBatch(batch: string | undefined) {
  if (batch) await rm(batch, { recursive: true, force: true }).catch(() => {});
}

// Project display metadata from the same text annotation sent to the engine.
// Keep paths host-only; preview requests verify that they name an owned staged copy.
export function readComposerAttachmentAppendix(text: string, elements: unknown) {
  if (!Array.isArray(elements)) return { text, files: [] };
  const element = elements.at(-1);
  const range = element?.byteRange;
  if (
    element?.placeholder !== marker ||
    !Number.isSafeInteger(range?.start) ||
    range.start < 0 ||
    range.end !== Buffer.byteLength(text) ||
    range.end - range.start > 6 * maxInlineTotal + 8192
  )
    return { text, files: [] };
  const prefix = Buffer.from(text).subarray(0, range.start).toString("utf8");
  if (Buffer.byteLength(prefix) !== range.start) return { text, files: [] };
  const appendix = text.slice(prefix.length);
  if (!appendix.startsWith(header)) return { text, files: [] };
  const lines = appendix.slice(header.length).split("\n");
  if (lines.length > MAX_FILE_ATTACHMENTS) return { text, files: [] };
  const files: {
    name: string;
    preparation?: AttachmentPreparation;
    preview?: string;
    documentPath?: string;
  }[] = [];
  let inlineRemaining = maxInlineTotal;
  // Account for previous previews without changing legacy inline text validation.
  let excerptBytes = 0;
  for (const line of lines) {
    try {
      const attachment = JSON.parse(line);
      if (
        !isAttachmentName(attachment?.name) ||
        !(
          typeof attachment.text === "string" ||
          (typeof attachment.path === "string" && isAbsolute(attachment.path))
        )
      )
        return { text, files: [] };
      const bytes = typeof attachment.text === "string" ? Buffer.from(attachment.text) : undefined;
      if (bytes) {
        // The roundtrip rejects synthetic UTF-16 surrogates in an untrusted history item.
        const parsed = inlineFileText(bytes, inlineRemaining);
        if (parsed !== attachment.text) return { text, files: [] };
        inlineRemaining -= bytes.length;
      }
      files.push({
        name: attachment.name,
        preparation: attachmentPreparation(attachment, {
          remainingBytes: inlineRemaining - excerptBytes,
        }),
        ...(!bytes &&
          previewDocumentName.test(attachment.name) && { documentPath: attachment.path as string }),
        ...(bytes && plainTextName.test(attachment.name) && { preview: attachment.text }),
      });
      if (!bytes && typeof attachment.documentExcerpt === "string")
        excerptBytes += Buffer.byteLength(attachment.documentExcerpt);
    } catch {
      return { text, files: [] };
    }
  }
  return { text: prefix, files };
}
