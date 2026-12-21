import { strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import {
  copyFile,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { ZipFile } from "yauzl";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import {
  readProjectDirectory,
  readProjectFile,
  readProjectFilePreview,
} from "@host/platform/files/projectFiles";

let sandbox: string;
let project: string;
beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), "codexbun-files-")));
  project = join(sandbox, "project");
  await mkdir(project);
});
afterEach(async () => {
  await rm(sandbox, { recursive: true, force: true });
});

test("lists a single layer, folders first; preserves Chinese and literal markup without following nested paths", async () => {
  await mkdir(join(project, "源码"));
  const text = "<script>不执行</script>\r\n";
  await writeFile(join(project, "源码", "示例.txt"), text);
  await writeFile(join(project, "说明.md"), "");
  expect(await readProjectDirectory(project, "")).toEqual({
    relativePath: "",
    truncated: false,
    entries: [
      { name: "源码", relativePath: "源码", kind: "directory" },
      { name: "说明.md", relativePath: "说明.md", kind: "file" },
    ],
  });
  expect((await readProjectDirectory(project, "源码")).entries[0].relativePath).toBe(
    "源码/示例.txt",
  );
  expect(await readProjectFile(project, "源码/示例.txt")).toEqual({
    relativePath: "源码/示例.txt",
    text,
  });
  expect((await readProjectFile(project, "说明.md")).text).toBe("");
});

test("serves validated project PNG bytes to preview only", async () => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=";
  await mkdir(join(project, "artifacts"));
  await writeFile(join(project, "artifacts", "dark.png"), Buffer.from(png, "base64"));
  expect(await readProjectFilePreview(project, "artifacts/dark.png")).toEqual({
    relativePath: "artifacts/dark.png",
    imageUrl: `data:image/png;base64,${png}`,
  });
  await expect(readProjectFile(project, "artifacts/dark.png")).rejects.toThrow();
  await expect(readProjectFilePreview(project, "../artifacts/dark.png")).rejects.toThrow();
  await writeFile(join(project, "fake.png"), "<svg/>");
  await expect(readProjectFilePreview(project, "fake.png")).rejects.toThrow("格式");
});

test("preserves both GIF frames and their delays in a project preview", async () => {
  const gif = Buffer.from(
    "47494638396101000100800000000000ffffff" +
      "21f904000a0000002c0000000001000100000202440100" +
      "21f90400140000002c00000000010001000002024c01003b",
    "hex",
  );
  await writeFile(join(project, "animation.GIF"), gif);
  expect(await readProjectFilePreview(project, "animation.GIF")).toEqual({
    relativePath: "animation.GIF",
    imageUrl: `data:image/gif;base64,${gif.toString("base64")}`,
  });
});

test("bounds inspection even when scanned entries are all excluded", async () => {
  await Promise.all(
    Array.from({ length: 201 }, (_, i) => writeFile(join(project, `.env.${i}`), "")),
  );
  expect(await readProjectDirectory(project, "")).toEqual({
    relativePath: "",
    entries: [],
    truncated: true,
    nextCursor: 200,
  });
});

test("recognizes image content without a matching extension and keeps binary previews read-only", async () => {
  const bmp = Buffer.alloc(58);
  bmp.write("BM");
  bmp.writeUInt32LE(58, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(1, 18);
  bmp.writeInt32LE(1, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  await writeFile(join(project, "thumbnail.bin"), bmp);
  expect(await readProjectFilePreview(project, "thumbnail.bin")).toEqual({
    relativePath: "thumbnail.bin",
    imageUrl: "data:image/bmp;base64," + bmp.toString("base64"),
  });
  await expect(readProjectFile(project, "thumbnail.bin")).rejects.toThrow("纯文本");

  const large = Buffer.alloc(200 * 1024, 0xff);
  large.write("ELF", 1);
  await writeFile(join(project, "payload"), large);
  await expect(readProjectFilePreview(project, "payload")).rejects.toThrow("不支持");
  await writeFile(
    join(project, "keydata.bin"),
    Buffer.from("\0-----BEGIN OPENSSH PRIVATE KEY-----"),
  );
  await expect(readProjectFilePreview(project, "keydata.bin")).rejects.toThrow("私钥");
});

test.each([
  ["preview.pdf", "第 1 页\nDocument preview marker"],
  ["notes.docx", "会议纪要\n甲\t乙\n丙"],
  ["data.xlsx", "【费用】\nA1: 合计\tC1: 12\nA2: 24\n\n【审核】\nB3: TRUE"],
  ["slides.pptx", "【幻灯片 1】\n第一页\n\n【幻灯片 2】\n第二页"],
])("reads %s in document order through preview only", async (name, documentText) => {
  await copyFile(new URL(`../../../fixtures/office/${name}`, import.meta.url), join(project, name));
  expect(await readProjectFilePreview(project, name)).toEqual({ relativePath: name, documentText });
  await expect(readProjectFile(project, name)).rejects.toThrow("纯文本");
});

test("requests one PDF or slide page and a bounded range on a selected workbook sheet", async () => {
  for (const name of ["preview.pdf", "slides.pptx", "data.xlsx"]) {
    await copyFile(
      new URL(`../../../fixtures/office/${name}`, import.meta.url),
      join(project, name),
    );
  }
  await expect(
    readProjectFilePreview(project, "preview.pdf", { kind: "pdf", page: 1 }),
  ).resolves.toEqual({
    relativePath: "preview.pdf",
    documentText: "Document preview marker",
    documentPage: { kind: "pdf", page: 1, pageCount: 1, truncated: false },
  });
  await expect(
    readProjectFilePreview(project, "preview.pdf", { kind: "pdf", page: 1, visual: true }),
  ).resolves.toMatchObject({ documentPage: { pdfBase64: expect.stringMatching(/^JVBER/) } });
  await expect(
    readProjectFilePreview(project, "slides.pptx", { kind: "pptx", page: 2 }),
  ).resolves.toEqual({
    relativePath: "slides.pptx",
    documentText: "第二页",
    documentPage: { kind: "pptx", page: 2, pageCount: 2, truncated: false },
  });
  await expect(
    readProjectFilePreview(project, "data.xlsx", {
      kind: "xlsx",
      sheet: 1,
      firstColumn: 3,
      rowCount: 1,
      columnCount: 1,
    }),
  ).resolves.toEqual({
    relativePath: "data.xlsx",
    documentText: "【费用】\nC1: 12",
    documentPage: {
      kind: "xlsx",
      sheet: 1,
      sheetNames: ["费用", "审核"],
      cells: [{ row: 1, column: 3, text: "12" }],
      firstRow: 1,
      firstColumn: 3,
      rowCount: 1,
      columnCount: 1,
      hasMoreRows: true,
      hasMoreColumns: false,
      truncated: false,
    },
  });
  await expect(
    readProjectFilePreview(project, "data.xlsx", { kind: "xlsx", sheet: 2 }),
  ).resolves.toMatchObject({ documentText: "【审核】\nB3: TRUE" });
  await expect(
    readProjectFilePreview(project, "data.xlsx", { kind: "xlsx", sheet: 1, rowCount: 101 }),
  ).rejects.toThrow("文档范围");
  await expect(
    readProjectFilePreview(project, "slides.pptx", { kind: "pptx", page: 3 }),
  ).rejects.toThrow("文档范围");
  await expect(
    readProjectFilePreview(project, "preview.pdf", { kind: "pptx", page: 1 }),
  ).rejects.toThrow("文档范围");
});

test("caps the combined Excel text and grid while keeping individual cell coordinates", async () => {
  const archive = unzipSync(
    await readFile(new URL("../../../fixtures/office/data.xlsx", import.meta.url)),
  );
  const rows = Array.from({ length: 40 }, (_, index) => {
    const row = index + 1;
    return `<row r="${row}"><c r="A${row}" t="inlineStr"><is><t>${"字\t\n".repeat(2_000)}</t></is></c></row>`;
  }).join("");
  archive["xl/worksheets/sheet1.xml"] = strToU8(
    `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
  );
  await writeFile(join(project, "large.xlsx"), zipSync(archive));
  const result = await readProjectFilePreview(project, "large.xlsx", { kind: "xlsx", sheet: 1 });
  expect(result).toMatchObject({ documentPage: { kind: "xlsx", truncated: true } });
  if (!("documentPage" in result) || result.documentPage?.kind !== "xlsx")
    throw new Error("Expected spreadsheet");
  expect(result.documentPage.cells?.[0]).toMatchObject({ row: 1, column: 1 });
  expect(result.documentPage.cells?.length).toBeLessThan(40);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(64 * 1024);
});

test("keeps Word paragraphs and table rows together on readable pages", async () => {
  const before = Array.from(
    { length: 40 },
    (_, i) => `<p><r><t>paragraph ${i + 1}</t></r></p>`,
  ).join("");
  const xml = `<document><body>${before}<tbl><tr><tc><p><r><t>left</t></r></p></tc><tc><p><r><t>right</t></r></p></tc></tr></tbl><p><r><t>after the table</t></r></p></body></document>`;
  await writeFile(join(project, "table.docx"), zipSync({ "word/document.xml": strToU8(xml) }));
  await expect(
    readProjectFilePreview(project, "table.docx", { kind: "docx", page: 2 }),
  ).resolves.toEqual({
    relativePath: "table.docx",
    documentText: "left\tright\nafter the table",
    documentPage: {
      kind: "docx",
      page: 2,
      pageCount: 2,
      truncated: false,
      blocks: [
        { start: 0, end: 10, cells: [0, 5] },
        { start: 11, end: 26 },
      ],
    },
  });
});

test("distinguishes a password-protected Office package from damaged or oversized data", async () => {
  const bytes = Buffer.alloc(1024);
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(bytes);
  for (const [i, name] of ["EncryptionInfo", "EncryptedPackage"].entries()) {
    const offset = 512 + 128 * i;
    bytes.write(name, offset, "utf16le");
    bytes.writeUInt16LE(2 * (name.length + 1), offset + 64);
    bytes[offset + 66] = 2;
  }
  await writeFile(join(project, "locked.docx"), bytes);
  await expect(
    readProjectFilePreview(project, "locked.docx", { kind: "docx", page: 1 }),
  ).rejects.toThrow("已加密");
  await writeFile(join(project, "locked.docx"), bytes.subarray(0, 640));
  await expect(
    readProjectFilePreview(project, "locked.docx", { kind: "docx", page: 1 }),
  ).rejects.toThrow("损坏");
  await writeFile(join(project, "locked.docx"), Buffer.alloc(16 * 1024 * 1024 + 1));
  await expect(
    readProjectFilePreview(project, "locked.docx", { kind: "docx", page: 1 }),
  ).rejects.toThrow("超过 16 MiB");
});

test("previews Office text above the former limit without opening embedded media", async () => {
  const text = "月度报告".repeat(16000);
  const zip = zipSync(
    {
      "word/media/photo.png": new Uint8Array(5 * 1024 * 1024),
      "word/document.xml": strToU8(`<document><t>${text}</t></document>`),
    },
    { level: 0 },
  );
  await writeFile(join(project, "report.docx"), zip);
  const openPart = vi.spyOn(ZipFile.prototype, "openReadStreamPromise");
  try {
    expect(await readProjectFilePreview(project, "report.docx")).toEqual({
      relativePath: "report.docx",
      documentText: text,
    });
    expect(openPart.mock.calls.map(([entry]) => entry.fileName)).toEqual(["word/document.xml"]);
  } finally {
    openPart.mockRestore();
  }
});

test("rejects invalid, private and oversized Office documents without returning partial text", async () => {
  const path = join(project, "notes.DOCX");
  const preview = () => readProjectFilePreview(project, "notes.DOCX");
  await writeFile(path, Buffer.alloc(16 * 1024 * 1024 + 1));
  await expect(preview()).rejects.toThrow("16 MiB");
  // Set only the directory's declared size, so the fixture needs no large allocation or inflate.
  const packageBytes = Buffer.from(
    zipSync({ "word/document.xml": strToU8("<document/>") }, { level: 6 }),
  );
  const directory = packageBytes.readUInt32LE(packageBytes.length - 6);
  packageBytes.writeUInt32LE(32 * 1024 * 1024 + 1, directory + 24);
  await writeFile(path, packageBytes);
  const openPart = vi.spyOn(ZipFile.prototype, "openReadStreamPromise");
  try {
    await expect(preview()).rejects.toThrow("上限");
    expect(openPart).not.toHaveBeenCalled();
  } finally {
    openPart.mockRestore();
  }
  for (const [xml, reason] of [
    ["<document><t>" + "字".repeat(350000) + "</t></document>", "上限"],
    ["<document><t>-----BEGIN OPENSSH PRIVATE KEY-----</t></document>", "私钥"],
    ["<!DOCTYPE document><document/>", "格式"],
  ]) {
    await writeFile(path, zipSync({ "word/document.xml": strToU8(xml) }));
    await expect(preview()).rejects.toThrow(reason);
  }
  await writeFile(path, Buffer.from("this is not a zip file"));
  await expect(preview()).rejects.toThrow("格式");
  await writeFile(join(project, "archive.zip"), zipSync({ readme: strToU8("hello") }));
  await expect(readProjectFilePreview(project, "archive.zip")).rejects.toThrow("不支持");
});

test("rejects forged paths before IO, including Win32 namespaces, devices, short names and ADS", async () => {
  for (const path of [
    "../outside",
    project,
    "/abs",
    "a/../b",
    "a\\b",
    "a//b",
    "./x",
    "C:foo",
    "C:/foo",
    "//server/share",
    "f:stream",
    "NUL.txt",
    "CONIN$",
    "COM¹.txt",
    "x.",
    "x ",
    "git~1/config",
    "x/".repeat(33) + "a",
    "\\\\.\\pipe\\demo",
  ]) {
    await expect(readProjectDirectory(project, path)).rejects.toThrow("仅支持项目内");
    await expect(readProjectFile(project, path)).rejects.toThrow("仅支持项目内");
  }
});

test("does not disclose hidden credentials in a listing, direct read or sensitive directory", async () => {
  await mkdir(join(project, ".git"));
  await writeFile(join(project, ".git", "config"), "sensitive");
  for (const name of [".env", ".Env.local", "id_rsa", "signing.pem", "credentials.json"]) {
    await writeFile(join(project, name), "sensitive");
    await expect(readProjectFile(project, name)).rejects.toThrow("仅支持项目内");
  }
  expect((await readProjectDirectory(project, "")).entries).toEqual([]);
  await expect(readProjectDirectory(project, ".git")).rejects.toThrow();
  await expect(readProjectFile(project, ".git/config")).rejects.toThrow();
  await expect(readProjectFile(join(project, ".git"), "config")).rejects.toThrow();
});

test("never follows a directory junction/symlink, including a linked workspace or ancestor", async () => {
  const outside = join(sandbox, "outside");
  await mkdir(join(outside, "inner"), { recursive: true });
  await writeFile(join(outside, "inner", "readme"), "outside");
  const alias = join(project, "shortcut");
  await symlink(outside, alias, process.platform === "win32" ? "junction" : "dir");
  expect((await readProjectDirectory(project, "")).entries).toEqual([]);
  await expect(readProjectDirectory(project, "shortcut/inner")).rejects.toThrow();
  await expect(readProjectFile(project, "shortcut/inner/readme")).rejects.toThrow();
  await expect(readProjectDirectory(alias, "")).rejects.toThrow();
  await expect(readProjectFile(join(alias, "inner"), "readme")).rejects.toThrow();
});

test("refuses multiply-linked files and textual private keys under innocuous names", async () => {
  const outside = join(sandbox, "outside");
  await writeFile(outside, "outside");
  await link(outside, join(project, "alias"));
  await expect(readProjectFile(project, "alias")).rejects.toThrow();
  await writeFile(join(project, "note"), "-----BEGIN OPENSSH PRIVATE KEY-----");
  await expect(readProjectFile(project, "note")).rejects.toThrow("私钥");
});

test.skipIf(process.platform === "win32")(
  "rejects socket and file symlink without opening them",
  async () => {
    const socket = createServer();
    await new Promise<void>((resolve, reject) =>
      socket.once("error", reject).listen(join(project, "socket"), resolve),
    );
    try {
      await writeFile(join(sandbox, "outside"), "outside");
      await symlink(join(sandbox, "outside"), join(project, "alias"));
      expect((await readProjectDirectory(project, "")).entries).toEqual([]);
      await expect(readProjectFile(project, "socket")).rejects.toThrow();
      await expect(readProjectFile(project, "alias")).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve) => socket.close(() => resolve()));
    }
  },
);

test("accepts the exact byte limit and rejects oversized, binary and invalid UTF-8", async () => {
  const name = join(project, "data");
  const limit = 128 * 1024;
  await writeFile(name, "x".repeat(limit));
  expect((await readProjectFile(project, "data")).text).toHaveLength(limit);
  await writeFile(name, "x".repeat(limit + 1));
  await expect(readProjectFile(project, "data")).rejects.toThrow("超过");
  for (const bytes of [
    [0, 65],
    [0xc3, 0x28],
    [0x1b, 0x41],
  ]) {
    await writeFile(name, Buffer.from(bytes));
    await expect(readProjectFile(project, "data")).rejects.toThrow("纯文本");
  }
});

test("pages large text without breaking UTF-8 or allowing partial writes or hidden private keys", async () => {
  const text = "x".repeat(128 * 1024 - 1) + "🐇下一页";
  const path = join(project, "large.txt");
  await writeFile(path, text);
  const first = await readProjectFilePreview(project, "large.txt");
  const next = await readProjectFilePreview(project, "large.txt", undefined, 1);
  if (!("pageText" in first) || !("pageText" in next)) throw Error("expected pages");
  expect(first.pageText + next.pageText).toBe(text);
  expect(next.page).toBe(2);
  await writeFile(path, "a".repeat(128 * 1024 - 1) + "🐇");
  expect(await readProjectFilePreview(project, "large.txt", undefined, 1)).toMatchObject({
    pageText: "🐇",
  });
  await writeFile(path, "a".repeat(128 * 1024) + "\uFEFF末页");
  expect(await readProjectFilePreview(project, "large.txt", undefined, 1)).toMatchObject({
    pageText: "\uFEFF末页",
  });
  await expect(readProjectFilePreview(project, "large.txt", undefined, 2)).rejects.toThrow();
  await writeFile(path, text + "\n-----BEGIN PRIVATE KEY-----");
  await expect(readProjectFilePreview(project, "large.txt")).rejects.toThrow();
});

test("blocks firmware and programs before image detection, paging or text editing", async () => {
  for (const [name, data] of [
    ["firmware.HEX", "x".repeat(140000)],
    ["program.exe", Buffer.from("89504e470d0a1a0a", "hex")],
    ["plugin.so.1", "plain"],
    ["renamed.txt", ":00000001FF\n"],
    ["program", "MZexample"],
    ["program.pdf", "MZ%PDF-1.6"],
    ["lib", Buffer.from("7f454c46", "hex")],
  ] as const) {
    await writeFile(join(project, name), data);
    await expect(readProjectFilePreview(project, name)).rejects.toThrow("不支持");
    await expect(readProjectFile(project, name)).rejects.toThrow();
  }
  await writeFile(join(project, "hex.ts"), "const color = '#fff';");
  expect(await readProjectFilePreview(project, "hex.ts")).toHaveProperty("text");
});
