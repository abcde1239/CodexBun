import { getResolvedPDFJS } from "unpdf";
import { projectFileErrors } from "@shared/workspace/projectFiles.ts";
import {
  InvalidDocumentRange,
  limitText,
  maxRangeTextBytes,
  PrivateDocumentText,
  privateDocumentText,
  type DocumentPreview,
} from "./documentPreview.ts";

const maxPages = 80;
const maxTextBytes = 1024 * 1024;
const noText = "此 PDF 的预览范围内没有可提取的文字，可能是扫描件。";
let reading = 0;

export async function readPdfText(data: Uint8Array) {
  return (await readPdfDocument(data)).text;
}

export async function readPdfDocument(
  data: Uint8Array,
  selectedPage?: number,
): Promise<DocumentPreview> {
  if (reading >= 2) throw new Error(projectFileErrors.busy);
  reading++;
  try {
    const { getDocument } = await getResolvedPDFJS();
    // Supply only already-verified file bytes. Do not load links, fonts or attachments.
    const task = getDocument({
      data,
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      useWasm: false,
      stopAtErrors: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void task.destroy().catch(() => {});
    }, 7000);
    try {
      const pdf = await task.promise;
      async function pageText(index: number) {
        const page = await pdf.getPage(index);
        try {
          const { items } = await page.getTextContent();
          return items
            .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
            .join("")
            .trim();
        } finally {
          page.cleanup();
        }
      }
      if (selectedPage !== undefined) {
        if (selectedPage > pdf.numPages) throw new InvalidDocumentRange();
        const selectedText = await pageText(selectedPage);
        if (privateDocumentText.test(selectedText)) throw new PrivateDocumentText();
        const { text, truncated } = limitText(selectedText || noText, maxRangeTextBytes);
        return {
          text,
          documentPage: { kind: "pdf", page: selectedPage, pageCount: pdf.numPages, truncated },
        };
      }
      const pages: string[] = [];
      let remaining = maxTextBytes;
      let truncated = pdf.numPages > maxPages;
      for (let index = 1; index <= Math.min(pdf.numPages, maxPages); index++) {
        const text = await pageText(index);
        if (!text) continue;
        const section = `第 ${index} 页\n${text}`;
        remaining -= Buffer.byteLength(section) + 2;
        if (remaining < 0) {
          truncated = true;
          break;
        }
        pages.push(section);
      }
      return {
        text: [
          ...(pages.length ? pages : [noText]),
          ...(truncated ? ["仅显示文档的部分内容。"] : []),
        ].join("\n\n"),
      };
    } catch (error) {
      if (error instanceof InvalidDocumentRange || error instanceof PrivateDocumentText)
        throw error;
      if (timedOut) throw new Error(projectFileErrors.pdfTimedOut);
      if (error instanceof Error && error.name === "PasswordException")
        throw new Error(projectFileErrors.encryptedPdf);
      throw new Error(projectFileErrors.invalidPdf);
    } finally {
      clearTimeout(timer);
      await task.destroy().catch(() => {});
    }
  } finally {
    reading--;
  }
}
