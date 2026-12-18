import {
  projectFileErrors,
  documentSpreadsheetLimits,
  type DocumentPage,
  type DocumentRange,
} from "@shared/workspace/projectFiles.ts";

export type SpreadsheetRange = Required<Extract<DocumentRange, { kind: "xlsx" }>>;
export type NormalizedDocumentRange = Exclude<DocumentRange, { kind: "xlsx" }> | SpreadsheetRange;
export type DocumentPreview = { text: string; documentPage?: DocumentPage };

export const maxRangeTextBytes = 64 * 1024;
export const { maxRow: maxExcelRow, maxColumn: maxExcelColumn } = documentSpreadsheetLimits;
export class InvalidDocumentRange extends Error {
  constructor() {
    super(projectFileErrors.invalidDocumentRange);
  }
}

export function normalizeDocumentRange(
  value: DocumentRange | undefined,
  extension: string,
): NormalizedDocumentRange | undefined {
  if (value === undefined) return;
  if (
    !value ||
    typeof value !== "object" ||
    !["pdf", "docx", "pptx", "xlsx"].includes(value.kind) ||
    "." + value.kind !== extension
  )
    throw new InvalidDocumentRange();
  const integer = (number: number, max: number) => {
    if (!Number.isSafeInteger(number) || number < 1 || number > max)
      throw new InvalidDocumentRange();
    return number;
  };
  if (value.kind !== "xlsx")
    return { kind: value.kind, page: integer(value.page, Number.MAX_SAFE_INTEGER) };
  const firstRow = integer(value.firstRow === undefined ? 1 : value.firstRow, maxExcelRow);
  const firstColumn = integer(
    value.firstColumn === undefined ? 1 : value.firstColumn,
    maxExcelColumn,
  );
  return {
    kind: "xlsx",
    sheet: integer(value.sheet, 2_048),
    firstRow,
    firstColumn,
    rowCount: Math.min(
      maxExcelRow - firstRow + 1,
      integer(
        value.rowCount === undefined ? documentSpreadsheetLimits.defaultRowCount : value.rowCount,
        documentSpreadsheetLimits.maxRowCount,
      ),
    ),
    columnCount: Math.min(
      maxExcelColumn - firstColumn + 1,
      integer(
        value.columnCount === undefined
          ? documentSpreadsheetLimits.defaultColumnCount
          : value.columnCount,
        documentSpreadsheetLimits.maxColumnCount,
      ),
    ),
  };
}

export function limitText(text: string, maxBytes: number) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return { text, truncated: false };
  return {
    text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, maxBytes), {
      stream: true,
    }),
    truncated: true,
  };
}

export const privateDocumentText =
  /-----BEGIN (?:[A-Z ]*PRIVATE KEY(?: BLOCK)?|PGP SECRET KEY BLOCK)-----/;
export class PrivateDocumentText extends Error {}
