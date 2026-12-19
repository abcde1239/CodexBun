import type { AttachmentPreparation } from "@shared/composer/attachmentInput";
import { limitText } from "../../platform/files/documentPreview.ts";

const pdfNoText = "此 PDF 的预览范围内没有可提取的文字，可能是扫描件。";
export const incompleteDocumentNote =
  "This excerpt is incomplete; the staged attachment contains additional content.";

/** Project the existing attachment record, never its path, excerpt, or error text. */
export function attachmentPreparation(
  record: {
    name: string;
    text?: unknown;
    documentExcerpt?: unknown;
    documentExcerptRange?: unknown;
    documentNote?: unknown;
    previewError?: unknown;
  },
  source?: { documentText: string } | { remainingBytes: number },
): AttachmentPreparation | undefined {
  if (typeof record.text === "string") return { kind: "body" };
  if (typeof record.previewError === "string") return { kind: "unavailable" };
  if (record.documentExcerpt === undefined) return { kind: "reference" };
  if (typeof record.documentExcerpt !== "string") return;
  if (!record.documentExcerpt.trim()) return { kind: "unavailable" };
  if (/\.pdf$/iu.test(record.name)) {
    // Live staging knows the full preview. History has only the wire text, so
    // match a partial explanation only at the exact UTF-8 budget boundary.
    const preview =
      source && "documentText" in source ? source.documentText : record.documentExcerpt;
    if (
      preview === pdfNoText ||
      (source &&
        "remainingBytes" in source &&
        source.remainingBytes > 0 &&
        record.documentNote === incompleteDocumentNote &&
        pdfNoText.startsWith(preview) &&
        limitText(pdfNoText, source.remainingBytes).text === preview)
    )
      return { kind: "unavailable" };
  }
  const range = record.documentExcerptRange;
  if (!range || typeof range !== "object" || !("kind" in range)) return;
  if (typeof range.kind !== "string" || !record.name.toLowerCase().endsWith(`.${range.kind}`))
    return;
  // The send path requests only the first page/sheet. Do not ascribe a range
  // to unrecognized or incomplete history, or repeat unvalidated object fields.
  const { kind } = range;
  if (kind === "xlsx" && "sheet" in range && range.sheet === 1)
    return { kind: "excerpt", range: { kind, sheet: 1 } };
  if ((kind === "pdf" || kind === "docx" || kind === "pptx") && "page" in range && range.page === 1)
    return { kind: "excerpt", range: { kind, page: 1 } };
}
