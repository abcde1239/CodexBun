import { open, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import { readOfficeText } from "../../platform/files/officePreview.ts";
import { createExcel, updateExcel, type Cell } from "./excel.ts";
import { unpack } from "./package.ts";
import { createPowerPoint, updatePowerPoint } from "./powerpoint.ts";
import { appendWord, createWord } from "./word.ts";

const maxInput = 16 * 1024 * 1024;
const argumentError = () =>
  new Error(
    "Invalid Office command arguments or data. Check the selected skill for the JSON schema.",
  );
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw argumentError();
  return value as Record<string, unknown>;
}
function array<T>(value: unknown, max: number, check: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) throw argumentError();
  return (value as unknown[]).map(check);
}
function text(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 16000 ||
    Array.from(value).some((ch) => {
      const cp = ch.codePointAt(0)!;
      return (
        (cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) ||
        (cp >= 0xd800 && cp <= 0xdfff) ||
        cp === 0xfffe ||
        cp === 0xffff
      );
    })
  )
    throw argumentError();
  return value;
}
function scalar(value: unknown): Cell {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return text(value);
}
function extension(path: string) {
  const ext = extname(path).toLowerCase();
  if (ext !== ".docx" && ext !== ".xlsx" && ext !== ".pptx") throw argumentError();
  return ext;
}

async function verifiedInput<T>(
  path: string,
  limit: number,
  read: (file: Awaited<ReturnType<typeof open>>, size: number) => Promise<T>,
) {
  const file = await open(path, "r");
  try {
    const first = await file.stat();
    if (!first.isFile() || first.size > limit)
      throw Error("Office input exceeds its file size limit or is not a regular file.");
    const result = await read(file, first.size);
    const last = await file.stat();
    if (
      first.size !== last.size ||
      first.mtimeMs !== last.mtimeMs ||
      first.ctimeMs !== last.ctimeMs
    )
      throw Error("Office input changed during the operation.");
    return result;
  } finally {
    await file.close();
  }
}

async function bytes(path: string, limit: number) {
  return verifiedInput(path, limit, async (file, size) => {
    const result = Buffer.alloc(size);
    if ((await file.read(result, 0, size, 0)).bytesRead !== size)
      throw Error("Incomplete Office input.");
    return result;
  });
}

async function main([action, first, second, third, ...rest]: string[]) {
  if (!first || rest.length) throw argumentError();
  if (action === "read" && !second && !third) {
    const ext = extension(first);
    console.log(await verifiedInput(first, maxInput, (file) => readOfficeText(file.fd, ext)));
    return;
  }
  if (!second || (action === "create" ? !!third : action !== "update" || !third))
    throw argumentError();
  const output = second;
  const ext = extension(output);
  const data = record(
    JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await bytes(third ?? first, 1024 * 1024)),
    ),
  );
  let result: Uint8Array;
  if (action === "create") {
    if (ext === ".docx") result = createWord(array(data.paragraphs, 1000, text));
    else if (ext === ".xlsx") {
      const names = new Set<string>();
      const sheets = array(data.sheets, 30, (value) => {
        const item = record(value);
        const name = text(item.name);
        const key = name.toUpperCase();
        if (!name.trim() || name.length > 31 || /[\\/?*[\]:]|^'|'$/.test(name) || names.has(key))
          throw argumentError();
        names.add(key);
        return { name, rows: array(item.rows, 10000, (row) => array(row, 512, scalar)) };
      });
      if (!sheets.length) throw argumentError();
      result = createExcel(sheets);
    } else {
      const slides = array(data.slides, 80, (value) => {
        const item = record(value);
        return { title: text(item.title), paragraphs: array(item.paragraphs, 18, text) };
      });
      if (!slides.length) throw argumentError();
      result = createPowerPoint(slides);
    }
  } else {
    if (extension(first) !== ext) throw argumentError();
    const parts = await unpack(await bytes(first, maxInput));
    if (ext === ".docx") result = appendWord(parts, array(data.appendParagraphs, 1000, text));
    else if (ext === ".xlsx") {
      const address = text(data.cell).toUpperCase();
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address)) throw argumentError();
      result = updateExcel(parts, text(data.sheet), address, scalar(data.value));
    } else {
      const slide = data.slide;
      if (typeof slide !== "number" || !Number.isSafeInteger(slide) || slide < 1)
        throw argumentError();
      result = updatePowerPoint(parts, slide, text(data.from), text(data.to));
    }
  }
  if (result.byteLength > maxInput) throw Error("Office output exceeds the file size limit.");
  await writeFile(output, result, { flag: "wx" });
  console.log(output);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Office operation failed.");
    process.exitCode = 1;
  });
}
