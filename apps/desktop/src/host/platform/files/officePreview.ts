import type { DocumentCell, WordBlock } from "@shared/workspace/projectFiles.ts";
import { read as readFileAt } from "node:fs";
import { promisify } from "node:util";
import {
  InvalidDocumentRange,
  limitText,
  maxExcelColumn,
  maxExcelRow,
  maxRangeTextBytes,
  PrivateDocumentText,
  privateDocumentText,
  type DocumentPreview,
  type NormalizedDocumentRange,
  type SpreadsheetRange,
} from "./documentPreview.ts";
import { posix } from "node:path";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { fromFdPromise, type Entry } from "yauzl";

const maxExpandedBytes = 32 * 1024 * 1024;
const maxTextBytes = 1024 * 1024;

export class OfficePreviewLimit extends Error {}
export class EncryptedOfficeDocument extends Error {}

const readAt = promisify(readFileAt);
const compoundFileSignature = Buffer.from("d0cf11e0a1b11ae1", "hex");
async function encryptedContainer(fd: number) {
  const signature = Buffer.alloc(8);
  if (
    (await readAt(fd, signature, 0, signature.length, 0)).bytesRead !== 8 ||
    !signature.equals(compoundFileSignature)
  )
    return false;
  // Password-protected OOXML uses these two compound-file directory streams.
  // A compound-file signature alone can also indicate a legacy Office file.
  const chunk = Buffer.alloc(64 * 1024);
  const names = new Set<string>();
  for (let position = 0; position < 16 * 1024 * 1024; position += chunk.length) {
    const { bytesRead } = await readAt(fd, chunk, 0, chunk.length, position);
    for (let offset = position === 0 ? 512 : 0; offset + 128 <= bytesRead; offset += 128) {
      const length = chunk.readUInt16LE(offset + 64);
      if (chunk[offset + 66] !== 2 || (length !== 30 && length !== 34)) continue;
      if (chunk.readUInt16LE(offset + length - 2) !== 0) continue;
      const name = chunk.toString("utf16le", offset, offset + length - 2);
      if (name === "EncryptionInfo" || name === "EncryptedPackage") names.add(name);
    }
    if (names.size === 2) return true;
    if (bytesRead < chunk.length) break;
  }
  return false;
}

function invalid(): never {
  throw new Error("Invalid Office document");
}

type XmlVisitor = {
  open?: (name: string, tag: SaxesTagNS) => void;
  text?: (name: string, value: string) => void;
  close?: (name: string) => void;
};

function visitXml(bytes: Buffer, root: string, visitor: XmlVisitor) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  let namespace: string;
  parser.on("doctype", invalid);
  parser.on("opentag", (tag) => {
    if (!stack.length) {
      if (tag.local !== root) invalid();
      namespace = tag.uri;
    }
    if (stack.length >= 128) throw new OfficePreviewLimit();
    // Slide text lives in DrawingML inside a PresentationML slide.
    const drawing = root === "sld" && /\/drawingml\/(?:2006\/)?main$/.test(tag.uri);
    const name = tag.uri === namespace || drawing ? tag.local : "";
    stack.push(name);
    visitor.open?.(name, tag);
  });
  parser.on("closetag", () => visitor.close?.(stack.pop()!));
  const content = (value: string) => visitor.text?.(stack.at(-1) ?? "", value);
  parser.on("text", content);
  parser.on("cdata", content);
  const bom = bytes.subarray(0, 2).toString("hex");
  const encoding = bom === "fffe" ? "utf-16le" : bom === "feff" ? "utf-16be" : "utf-8";
  parser.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close();
}

type ReadXml = (name: string, root: string, visitor: XmlVisitor) => Promise<void>;
type Append = (value: string) => void;

function decodeSpreadsheetText(value: string) {
  // Decode once: an escaped underscore can introduce a literal escape-looking sequence.
  return value.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

async function relatedParts(read: ReadXml, sheet: boolean) {
  const folder = sheet ? "xl" : "ppt";
  const root = sheet ? "workbook" : "presentation";
  const parts: { name: string; id: string }[] = [];
  await read(`${folder}/${root}.xml`, root, {
    open(name, tag) {
      if (name !== (sheet ? "sheet" : "sldId")) return;
      const id = Object.values(tag.attributes).find(
        (attr) => attr.local === "id" && attr.uri.endsWith("/relationships"),
      )?.value;
      if (!id) invalid();
      parts.push({ name: tag.attributes.name?.value ?? "", id });
    },
  });
  const targets = new Map<string, string | undefined>();
  await read(`${folder}/_rels/${root}.xml.rels`, "Relationships", {
    open(name, tag) {
      if (name !== "Relationship") return;
      const { Id, Target, Type, TargetMode } = tag.attributes;
      if (!Id || !Target || !Type || targets.has(Id.value)) invalid();
      let target: string | undefined;
      if (Type.value.endsWith(sheet ? "/worksheet" : "/slide")) {
        if (TargetMode?.value === "External") invalid();
        target = posix.normalize(
          Target.value.startsWith("/") ? Target.value.slice(1) : posix.join(folder, Target.value),
        );
        if (!target.startsWith(`${folder}/`)) invalid();
      }
      targets.set(Id.value, target);
    },
  });
  return parts.flatMap(({ name, id }) => {
    if (!targets.has(id)) invalid();
    const target = targets.get(id);
    return target ? [{ name, target }] : [];
  });
}

async function workbook(
  read: ReadXml,
  hasStrings: boolean,
  append: Append,
  range?: SpreadsheetRange,
) {
  const sheets = await relatedParts(read, true);
  if (range && !sheets[range.sheet - 1]) throw new InvalidDocumentRange();
  const sheetNames = range ? sheets.map(({ name }) => name.slice(0, 128)) : [];
  if (range && Buffer.byteLength(JSON.stringify(sheetNames)) > 12 * 1024)
    throw new OfficePreviewLimit();
  if (sheetNames.some((name) => privateDocumentText.test(name))) throw new PrivateDocumentText();
  const cells: DocumentCell[] = [];
  // Budget both the JSON cell records and the readable text sent alongside them.
  let remaining = 48 * 1024;
  let truncated = false;
  let full = false;
  const strings: string[] = [];
  if (hasStrings) {
    let value = "";
    let run = "";
    let phonetic = false;
    await read("xl/sharedStrings.xml", "sst", {
      open(name) {
        if (name === "si") value = "";
        if (name === "rPh") phonetic = true;
        if (name === "t") run = "";
      },
      text(name, text) {
        if (name === "t" && !phonetic) run += text;
      },
      close(name) {
        if (name === "t" && !phonetic) value += decodeSpreadsheetText(run);
        if (name === "rPh") phonetic = false;
        if (name === "si") strings.push(value);
      },
    });
  }
  let lastRow = 0;
  let lastColumn = 0;
  for (const sheet of range ? [sheets[range.sheet - 1]!] : sheets) {
    append(`【${sheet.name}】\n`);
    let cell: { address: string; type: string; value: string; formula: string } | undefined;
    let run = "";
    let rowStarted = false;
    let row = 0;
    let column = 0;
    let included = true;
    let cellRow = 0;
    await read(sheet.target, "worksheet", {
      open(name, tag) {
        if (name === "t") run = "";
        if (name === "row") {
          rowStarted = false;
          row = Number(tag.attributes.r?.value ?? row + 1);
          column = 0;
        }
        if (name === "c") {
          const address = tag.attributes.r?.value ?? "";
          if (range) {
            const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(address);
            if (address && !match) invalid();
            cellRow = match ? Number(match[2]) : row;
            column = match ? columnNumber(match[1]!) : column + 1;
            if (
              cellRow < 1 ||
              cellRow > maxExcelRow ||
              column > maxExcelColumn ||
              !Number.isSafeInteger(cellRow)
            )
              invalid();
            lastRow = Math.max(lastRow, cellRow);
            lastColumn = Math.max(lastColumn, column);
            included =
              cellRow >= range.firstRow &&
              cellRow < range.firstRow + range.rowCount &&
              column >= range.firstColumn &&
              column < range.firstColumn + range.columnCount;
          }
          cell = {
            address: address || (range ? cellLabel(column) + row : ""),
            type: tag.attributes.t?.value ?? "",
            value: "",
            formula: "",
          };
        }
      },
      text(name, text) {
        if (!cell || !included) return;
        if (name === "v") cell.value += text;
        if (name === "t" && cell.type === "inlineStr") run += text;
        if (name === "f") cell.formula += text;
      },
      close(name) {
        if (name === "row" && rowStarted) append("\n");
        if (name === "t" && included && cell?.type === "inlineStr")
          cell.value += decodeSpreadsheetText(run);
        if (name !== "c" || !cell) return;
        if (!included) {
          cell = undefined;
          return;
        }
        let value = cell.value;
        if (cell.type === "s") {
          if (!/^\d+$/.test(value) || strings[Number(value)] === undefined) invalid();
          value = strings[Number(value)];
        } else if (cell.type === "b" && value) {
          value = value === "1" ? "TRUE" : "FALSE";
        }
        if (value || cell.formula) {
          const rawText = value || `=${cell.formula}`;
          if (range) {
            if (privateDocumentText.test(rawText)) throw new PrivateDocumentText();
            const result = limitText(rawText, 2 * 1024);
            const record = { row: cellRow, column, text: result.text };
            const entry = `${cell.address}: ${record.text}`;
            const bytes =
              Buffer.byteLength(JSON.stringify(record)) +
              Buffer.byteLength(JSON.stringify(entry)) +
              3;
            if (full || remaining < bytes) {
              truncated = true;
              full = true;
            } else {
              truncated ||= result.truncated;
              remaining -= bytes;
              cells.push(record);
              if (rowStarted) append("\t");
              append(entry);
              rowStarted = true;
            }
          } else {
            if (rowStarted) append("\t");
            if (cell.address) append(`${cell.address}: `);
            append(rawText);
            rowStarted = true;
          }
        }
        cell = undefined;
      },
    });
    append("\n");
  }
  if (range)
    return {
      ...range,
      sheetNames,
      cells,
      truncated,
      hasMoreRows: lastRow >= range.firstRow + range.rowCount,
      hasMoreColumns: lastColumn >= range.firstColumn + range.columnCount,
    };
}

function columnNumber(label: string) {
  let column = 0;
  for (let index = 0; index < label.length; index++)
    column = column * 26 + label.charCodeAt(index) - 64;
  return column;
}

function cellLabel(column: number) {
  let label = "";
  for (let i = column; i > 0; i = Math.floor((i - 1) / 26))
    label = String.fromCharCode(65 + ((i - 1) % 26)) + label;
  return label;
}

export async function readOfficeText(fd: number, extension: string) {
  return (await readOfficeDocument(fd, extension)).text;
}

export async function readOfficeDocument(
  fd: number,
  extension: string,
  range?: NormalizedDocumentRange,
): Promise<DocumentPreview> {
  // The verified FileHandle owns the descriptor and rechecks it after parsing.
  // ZIP directory and selected XML reads are positional; media entries stay on disk.
  const archive = await fromFdPromise(fd, { autoClose: false, strictFileNames: true }).catch(
    async (error: unknown) => {
      if (await encryptedContainer(fd)) throw new EncryptedOfficeDocument();
      throw error;
    },
  );
  if (archive.entryCount > 2048) throw new OfficePreviewLimit();
  const entries = new Map<string, Entry>();
  let expanded = 0;
  for await (const entry of archive.eachEntry()) {
    expanded += entry.uncompressedSize;
    if (expanded > maxExpandedBytes) throw new OfficePreviewLimit();
    if (entry.isEncrypted()) throw new EncryptedOfficeDocument();
    if (entries.has(entry.fileName)) invalid();
    entries.set(entry.fileName, entry);
  }
  const read: ReadXml = async (name, root, visitor) => {
    const entry = entries.get(name);
    if (!entry) invalid();
    // Read each part at most once, even if multiple relationships target it.
    entries.delete(name);
    const chunks: Buffer[] = [];
    const stream = await archive.openReadStreamPromise(entry);
    let length = 0;
    for await (const chunk of stream) {
      length += chunk.length;
      if (length > entry.uncompressedSize) invalid();
      chunks.push(chunk);
    }
    if (length !== entry.uncompressedSize) invalid();
    visitXml(Buffer.concat(chunks, length), root, visitor);
  };
  const output: string[] = [];
  let length = 0;
  let truncated = false;
  let keyTail = "";
  const append: Append = (value) => {
    if (range && range.kind !== "xlsx") {
      if (privateDocumentText.test(keyTail + value)) throw new PrivateDocumentText();
      keyTail = (keyTail + value).slice(-256);
    }
    if (truncated || !value) return;
    const bytes = Buffer.byteLength(value);
    if (range && bytes > maxRangeTextBytes - length) {
      output.push(limitText(value, maxRangeTextBytes - length).text);
      truncated = true;
      return;
    }
    length += bytes;
    if (length > maxTextBytes) throw new OfficePreviewLimit();
    output.push(value);
  };
  let page:
    | { blocks?: WordBlock[]; kind: "docx" | "pptx"; page: number; pageCount: number }
    | undefined;
  if (extension === ".docx") {
    const selected = range?.kind === "docx" ? range.page : undefined;
    const blocks: WordBlock[] = [];
    const count = await word(read, append, blocks, selected);
    if (selected !== undefined) {
      if (selected > count) throw new InvalidDocumentRange();
      page = {
        kind: "docx",
        page: selected,
        pageCount: count,
        ...(!truncated && blocks.length && { blocks }),
      };
    }
  } else if (extension === ".pptx") {
    const slides = await relatedParts(read, false);
    const selected = range?.kind === "pptx" ? range.page : undefined;
    if (selected !== undefined && !slides[selected - 1]) throw new InvalidDocumentRange();
    const offset = selected === undefined ? 0 : selected - 1;
    const limit = selected === undefined ? slides.length : selected;
    for (let index = offset; index < limit; index++) {
      if (!range) append(`【幻灯片 ${index + 1}】\n`);
      await read(slides[index]!.target, "sld", {
        text(name, value) {
          if (name === "t") append(value);
        },
        close(name) {
          if (name === "br" || name === "p") append("\n");
        },
      });
      if (!range) append("\n");
    }
    if (selected !== undefined) page = { kind: "pptx", page: selected, pageCount: slides.length };
  } else {
    const sheet = await workbook(
      read,
      entries.has("xl/sharedStrings.xml"),
      append,
      range?.kind === "xlsx" ? range : undefined,
    );
    if (sheet)
      return {
        text: output.join("").trimEnd(),
        documentPage: { ...sheet, truncated: sheet.truncated || truncated },
      };
  }
  // A structured Word page indexes into this text; only omit the final block separator.
  const lastBlock = page?.blocks?.at(-1);
  if (!lastBlock) while (output.at(-1) === "\n") output.pop();
  const text = output.join("").slice(0, lastBlock?.end);
  return { text, ...(page && { documentPage: { ...page, truncated } }) };
}

async function word(read: ReadXml, append: Append, layout: WordBlock[], selected?: number) {
  // Readable Word pages use ordered blocks, since XML alone does not specify
  // the layout. A paragraph outside a table or a complete table row is a block.
  const blocksPerPage = 40;
  let blocks = 0;
  let offset = 0;
  let block: WordBlock = { start: 0, end: 0 };
  const included = () =>
    selected !== undefined && Math.floor(blocks / blocksPerPage) + 1 === selected;

  let rowDepth = 0;
  let cellDepth = 0;
  let rowStarted = false;
  let paragraphEnded = false;
  let blockStarted = false;
  const emit = (text: string) => {
    blockStarted = true;
    if (selected === undefined || included()) {
      append(text);
      offset += text.length;
    }
  };
  const endBlock = () => {
    if (included()) layout.push({ ...block, end: offset });
    emit("\n");
    block = { start: offset, end: offset };
    blocks++;
    blockStarted = false;
  };
  const text = (value: string) => {
    if (paragraphEnded) emit("\n");
    paragraphEnded = false;
    emit(value);
  };
  await read("word/document.xml", "document", {
    open(name, tag) {
      if (included() && !rowDepth) {
        const val = Object.values(tag.attributes).find((attr) => attr.local === "val")?.value;
        if (name === "pStyle" && val) {
          const heading = /^(?:heading|标题)\s*([1-9])$/i.exec(val);
          if (heading || /^title$/i.test(val)) block.heading = Number(heading?.[1] ?? 1);
        }
        if (name === "jc" && (val === "center" || val === "right")) block.align = val;
        if (name === "b" && offset === block.start && !/^(false|0|off)$/i.test(val ?? ""))
          block.bold = true;
      }
      if (name === "tr" && rowDepth++ === 0) rowStarted = false;
      if (name === "tc" && cellDepth++ === 0) {
        if (rowStarted) emit("\t");
        if (included() && (block.cells?.length ?? 0) < 128) (block.cells ??= []).push(offset);
        rowStarted = true;
      }
    },
    text(name, value) {
      if (name === "t") text(value);
    },
    close(name) {
      if (name === "tab") text("\t");
      if (name === "br" || name === "cr") text("\n");
      if (name === "p") {
        if (rowDepth) paragraphEnded = true;
        else endBlock();
      }
      if (name === "tc" && --cellDepth === 0) paragraphEnded = false;
      if (name === "tr" && --rowDepth === 0) endBlock();
    },
  });
  if (blockStarted) blocks++;
  return Math.max(1, Math.ceil(blocks / blocksPerPage));
}
