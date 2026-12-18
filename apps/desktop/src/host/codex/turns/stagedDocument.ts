import { extname, isAbsolute, relative, sep } from "node:path";
import { composerAttachmentOwner } from "./composerAttachments.ts";
import { readProjectFilePreview } from "../../platform/files/projectFiles.ts";
import type { DocumentRange, HistoricalDocument } from "@shared/workspace/projectFiles.ts";
import { previewDocumentName } from "@shared/composer/attachmentInput.ts";

export async function readStagedDocument(
  directory: string | undefined,
  cwd: string,
  thread: string,
  path: string,
  name: string,
) {
  return (await readStagedDocumentPreview(directory, cwd, thread, path, name)).text;
}

export async function readStagedDocumentPreview(
  directory: string | undefined,
  cwd: string,
  thread: string,
  path: string,
  name: string,
  documentRange?: DocumentRange,
): Promise<HistoricalDocument> {
  if (!directory) throw new Error("找不到附件副本。");
  const extension = extname(name).toLowerCase();
  const part = relative(directory, path);
  const [owner, batch, file, ...extra] = part.split(sep);
  if (
    isAbsolute(part) ||
    extra.length ||
    owner !== composerAttachmentOwner(cwd, thread) ||
    !/^files-[a-z0-9]{6}$/i.test(batch) ||
    !/^[1-4]\.[a-z]+$/i.test(file) ||
    !previewDocumentName.test(name) ||
    extname(file).toLowerCase() !== extension
  )
    throw new Error("附件不属于当前会话。");
  const preview = await readProjectFilePreview(
    directory,
    [owner, batch, file].join("/"),
    documentRange,
  );
  if (!("documentText" in preview)) throw new Error("无法读取文档附件。");
  const { documentText, documentPage } = preview;
  return { text: documentText, ...(documentPage && { documentPage }) };
}
