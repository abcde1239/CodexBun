// Page, sheet, row and column indexes start at 1.
export type DocumentRange =
  | { kind: "pdf" | "docx" | "pptx"; page: number; visual?: true }
  | {
      kind: "xlsx";
      sheet: number;
      firstRow?: number;
      firstColumn?: number;
      rowCount?: number;
      columnCount?: number;
    };

export const documentSpreadsheetLimits = {
  defaultRowCount: 40,
  defaultColumnCount: 16,
  maxRowCount: 100,
  maxColumnCount: 32,
  maxRow: 1_048_576,
  maxColumn: 16_384,
} as const;

export type DocumentCell = { row: number; column: number; text: string };

export type WordBlock = {
  start: number;
  end: number;
  heading?: number;
  bold?: boolean;
  align?: "center" | "right";
  cells?: number[];
};
export type DocumentPage =
  | {
      kind: "pdf" | "docx" | "pptx";
      page: number;
      pageCount: number;
      truncated: boolean;
      pdfBase64?: string;
      blocks?: WordBlock[];
    }
  | {
      kind: "xlsx";
      sheet: number;
      sheetNames: string[];
      cells?: DocumentCell[];
      firstRow: number;
      firstColumn: number;
      rowCount: number;
      columnCount: number;
      hasMoreRows: boolean;
      hasMoreColumns: boolean;
      truncated: boolean;
    };

export type ProjectFileRequest = {
  workspacePath: string;
  relativePath: string;
  cursor?: number;
  documentRange?: DocumentRange;
};

export type HistoricalDocumentRequest = {
  workspacePath: string;
  threadId: string;
  turnId: string;
  index: number;
  documentRange?: DocumentRange;
};

export type HistoricalDocument = { text: string; documentPage?: DocumentPage };

export type ProjectDirectoryEntry = {
  name: string;
  relativePath: string;
  kind: "directory" | "file";
};

export type ProjectDirectory = {
  relativePath: string;
  entries: ProjectDirectoryEntry[];
  truncated: boolean;
  nextCursor?: number;
};

export type ProjectFile = { relativePath: string; text: string };

export type ProjectFilePreview =
  | { relativePath: string; pageText: string; page: number; pageCount: number }
  | ProjectFile
  | { relativePath: string; imageUrl: string }
  | { relativePath: string; documentText: string; documentPage?: DocumentPage };

export const projectDirectoryLimit = 200;
export const officeFileLimitMiB = 16;

// Only these messages may cross into the UI. Never render an arbitrary IPC error/stack.
export const projectFileErrors = {
  invalid: "仅支持项目内的普通文件和目录。",
  changed: "项目内容已变化，请重新读取。",
  binary: "仅支持 UTF-8 纯文本预览。",
  textPreviewOversized: "文本超过 8 MiB，无法预览。",
  oversized: "文件超过 128 KiB，无法编辑。",
  imageOversized: "图片超过 8 MiB，无法预览。",
  unsupported: "不支持预览此二进制文件。",
  officeOversized: `文档超过 ${officeFileLimitMiB} MiB，无法预览。`,
  officeContentLimit: "文档内容超过预览上限。",
  invalidPdf: "无法读取此 PDF，文件格式无效或已损坏。",
  invalidOffice: "无法读取此 Office 文档，文件格式无效或已损坏。",
  encryptedPdf: "此 PDF 已加密，无法读取正文。",
  encryptedOffice: "此 Office 文档已加密，无法读取正文。",
  pdfTimedOut: "解析 PDF 超时。",
  invalidDocumentRange: "文档范围超出可读取的页、工作表或单元格范围。",
  invalidImage: "无法预览此图片，文件格式与扩展名不符。",
  privateKey: "不预览私钥文件。",
  busy: "正在读取项目，请稍后重试。",
  staleWorkspace: "项目已切换，请重新打开项目工具。",
  unavailable: "无法读取项目内容，可能已移动或无权访问。",
} as const;
