import { beforeEach, expect, test, vi } from "vite-plus/test";
import { fromByteArray } from "base64-js";
import {
  attachmentTextPreview,
  attachmentDataUrl,
} from "../../src/shared/attachments/attachmentData";
import {
  isMobileChatAttachments,
  isMobileMessageAttachment,
  isProgress,
  mobileChatAttachmentMaxFileBytes,
  mobileChatAttachmentMaxImageBytes,
} from "@codexbun/mobile-protocol/chats";

const { getImageAsync, getDocumentAsync, manipulate, files } = vi.hoisted(() => ({
  getImageAsync: vi.fn(),
  getDocumentAsync: vi.fn(),
  manipulate: vi.fn(),
  files: new Map<string, { chunks: Uint8Array[]; size: number }>(),
}));
vi.mock("expo-clipboard", () => ({ getImageAsync }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync }));
vi.mock("expo-image-manipulator", () => ({
  ImageManipulator: { manipulate },
  SaveFormat: { JPEG: "jpeg" },
}));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    get size() {
      return files.get(this.uri)?.size ?? 3;
    }
    get exists() {
      return files.has(this.uri);
    }
    delete() {
      files.delete(this.uri);
    }
    readableStream() {
      const chunks = files.get(this.uri)?.chunks ?? [new Uint8Array([65, 66, 67])];
      return new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      });
    }
  },
}));
import {
  pasteComposerImage,
  pickComposerAttachments,
} from "../../src/features/composer/composerAttachments";

function asset(name: string, mimeType: string | undefined, bytes: Uint8Array, size = bytes.length) {
  const uri = `content://fixture/${name}`;
  const split = Math.floor(bytes.length / 2);
  files.set(uri, { chunks: [bytes.subarray(0, split), bytes.subarray(split)], size });
  return { uri, name, mimeType, size };
}

test("uses the image-only clipboard API and leaves ordinary clipboard content in the text input", async () => {
  getImageAsync.mockResolvedValueOnce(null);
  expect(await pasteComposerImage([])).toMatchObject({ items: [], warning: expect.any(String) });
  getImageAsync.mockResolvedValueOnce({ data: "data:image/jpeg;base64,/9j/\n" });
  expect(await pasteComposerImage([])).toEqual({
    items: [{ name: "剪贴板图片.jpg", mimeType: "image/jpeg", base64: "/9j/" }],
  });
  expect(getImageAsync).toHaveBeenLastCalledWith({ format: "jpeg", jpegQuality: 0.74 });
});

test("limits UTF-8 preview before decoding and drops a partial final character", () => {
  const name = "中文.txt";
  const mimeType = "text/plain";
  const prefix = "t".repeat(16 * 1024 - 1);
  const base64 = fromByteArray(new TextEncoder().encode(prefix + "中文"));
  expect(attachmentTextPreview({ name, mimeType, base64 })).toEqual({
    text: prefix,
    truncated: true,
  });
  expect(attachmentTextPreview({ name, mimeType, base64: "/w==" })).toBeUndefined();
  expect(
    attachmentTextPreview({ name: "archive.zip", mimeType: "application/zip", base64: "QUJD" }),
  ).toBeUndefined();
});

test("multi-select reads local document bytes, rejects remote URIs and preserves the canceled draft", async () => {
  const samples = [
    ["plan.pdf", "application/pdf", new Uint8Array([37, 80, 68, 70, 45, 128])],
    [
      "report.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      new Uint8Array([80, 75, 3, 4, 255]),
    ],
    ["dump.bin", undefined, new Uint8Array([0, 255, 7, 18])],
  ] as const;
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: samples.map(([name, mimeType, bytes]) => asset(name, mimeType, bytes)),
  });
  const result = await pickComposerAttachments([]);
  expect(result).toEqual({
    items: samples.map(([name, mime, bytes]) => ({
      name,
      mimeType: mime ?? "application/octet-stream",
      base64: fromByteArray(bytes),
    })),
    warning: undefined,
  });
  expect(getDocumentAsync).toHaveBeenLastCalledWith({
    multiple: true,
    copyToCacheDirectory: false,
  });
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [
      { uri: "https://example.test/ignored.txt", mimeType: "text/plain", name: "ignored.txt" },
      asset("notes.txt", "text/plain", new Uint8Array([65, 66, 67])),
    ],
  });
  const extended = await pickComposerAttachments(result.items);
  expect(extended).toEqual({
    items: [...result.items, { name: "notes.txt", mimeType: "text/plain", base64: "QUJD" }],
    warning: "无法读取所选文件。",
  });
  getDocumentAsync.mockResolvedValueOnce({ canceled: true, assets: null });
  const canceled = await pickComposerAttachments(extended.items);
  expect(canceled.items).toBe(extended.items);
  expect(canceled.warning).toBeUndefined();
});

test("allows an empty file at the aggregate byte limit, but rejects an empty image or an extra byte", async () => {
  const full = fromByteArray(new Uint8Array(mobileChatAttachmentMaxFileBytes));
  const draft = ["first.bin", "second.bin"].map((name) => ({
    name,
    mimeType: "application/octet-stream",
    base64: full,
  }));
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [
      asset("empty.png", "image/png", new Uint8Array()),
      asset("one-more.bin", "application/octet-stream", new Uint8Array([255]), 0),
      asset("empty.txt", "text/plain", new Uint8Array()),
    ],
  });
  const { items, warning } = await pickComposerAttachments(draft);
  expect(items).toHaveLength(3);
  expect(items[2]).toEqual({ name: "empty.txt", mimeType: "text/plain", base64: "" });
  expect(warning).toBe("图片为空，无法添加。");
  expect(attachmentTextPreview(items[2])).toEqual({ text: "", truncated: false });
});

test("bounds unknown-size streams and enforces image count and total item count in a mixed batch", async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [
      asset(
        "large.bin",
        "application/octet-stream",
        new Uint8Array(mobileChatAttachmentMaxFileBytes + 1),
        0,
      ),
    ],
  });
  expect(await pickComposerAttachments([])).toEqual({ items: [], warning: "文件超过大小上限。" });
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [
      asset("large.png", "image/png", new Uint8Array(mobileChatAttachmentMaxImageBytes + 1), 0),
    ],
  });
  expect(await pickComposerAttachments([])).toEqual({ items: [], warning: "文件超过大小上限。" });
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [
      asset("one.png", "image/png", png),
      asset("two.png", "image/png", png),
      asset("three.png", "image/png", png),
      asset("one.txt", "text/plain", new Uint8Array([65])),
      asset("two.txt", "text/plain", new Uint8Array([66])),
      asset("three.txt", "text/plain", new Uint8Array([67])),
    ],
  });
  const result = await pickComposerAttachments([]);
  expect(result.items.map(({ name }) => name)).toEqual([
    "one.png",
    "two.png",
    "three.png",
    "one.txt",
    "two.txt",
    "three.txt",
  ]);
  expect(result.warning).toBeUndefined();
});

beforeEach(() => {
  manipulate.mockReset();
  files.clear();
});

const imageSourceLimit = 24 * 1024 * 1024;
const jpegBytes = new Uint8Array([255, 216, 255]);

function mockJpegSave(...sizes: number[]) {
  const releaseImage = vi.fn();
  const releaseContext = vi.fn();
  const saveAsync = vi.fn();
  const savedUris = sizes.map((size, index) => {
    const uri = `file:///cache/normalized-${index}.jpg`;
    files.set(uri, { chunks: [jpegBytes], size });
    saveAsync.mockResolvedValueOnce({ uri });
    return uri;
  });
  manipulate.mockReturnValue({
    renderAsync: async () => ({ saveAsync, release: releaseImage }),
    release: releaseContext,
  });
  return { saveAsync, savedUris, releaseImage, releaseContext };
}

test.each([
  ["photo.bin", " IMAGE/HEIC ; charset=binary", "photo.jpg"],
  ["photo.HEIF", "application/octet-stream", "photo.jpg"],
  ["photo.HEIC", undefined, "photo.jpg"],
  ["photo", "image/heif", "photo.jpg"],
])("normalizes %s (%s) to a JPEG using the original picker URI", async (name, mime, output) => {
  const source = asset(name, mime, new Uint8Array([1, 2, 3]));
  const { saveAsync, savedUris, releaseImage, releaseContext } = mockJpegSave(
    mobileChatAttachmentMaxImageBytes + 1,
    jpegBytes.length,
  );
  getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [source] });

  expect(await pickComposerAttachments([])).toEqual({
    items: [{ name: output, mimeType: "image/jpeg", base64: "/9j/" }],
    warning: undefined,
  });
  expect(manipulate).toHaveBeenCalledExactlyOnceWith(source.uri, {
    maxWidth: 1600,
    maxHeight: 1600,
  });
  expect(saveAsync.mock.calls).toEqual([
    [{ compress: 0.82, format: "jpeg" }],
    [{ compress: 0.62, format: "jpeg" }],
  ]);
  expect(savedUris.every((uri) => !files.has(uri))).toBe(true);
  expect(files.has(source.uri)).toBe(true);
  expect(releaseImage).toHaveBeenCalledOnce();
  expect(releaseContext).toHaveBeenCalledOnce();
});

test.each([
  [0, "无法读取所选文件。"],
  [imageSourceLimit + 1, "图片原文件超过 24 MB。"],
])("does not decode an oversized HEIF source with reported size %i", async (size, warning) => {
  const source = asset("large.heif", undefined, new Uint8Array(imageSourceLimit + 1), size);
  getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [source] });

  expect(await pickComposerAttachments([])).toEqual({ items: [], warning });
  expect(manipulate).not.toHaveBeenCalled();
  expect(files.has(source.uri)).toBe(true);
});

test("counts HEIC as an image before attempting conversion", async () => {
  const draft = Array.from({ length: 20 }, (_, i) => `${i}.jpg`).map((name) => ({
    name,
    mimeType: "image/jpeg",
    base64: "/9j/",
  }));
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [asset("third.heic", undefined, new Uint8Array([1]))],
  });

  expect(await pickComposerAttachments(draft)).toEqual({
    items: draft,
    warning: "每条消息最多添加 20 个附件。",
  });
  expect(manipulate).not.toHaveBeenCalled();
});

test("releases the conversion context and retains the draft after a HEIC decode failure", async () => {
  const existing = { name: "notes.txt", mimeType: "text/plain", base64: "QUJD" };
  const draft = [existing];
  const source = asset("unreadable.heic", "image/heic", new Uint8Array([1]));
  const release = vi.fn();
  manipulate.mockReturnValue({
    renderAsync: vi.fn().mockRejectedValue(new Error("Cannot decode HEIC")),
    release,
  });
  getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [source] });

  expect(await pickComposerAttachments(draft)).toEqual({
    items: [existing],
    warning: "Cannot decode HEIC",
  });
  expect(draft).toEqual([existing]);
  expect(release).toHaveBeenCalledOnce();
  expect(files.has(source.uri)).toBe(true);
});

test("cleans up conversion outputs that never meet the JPEG byte limit", async () => {
  const { saveAsync, savedUris, releaseImage, releaseContext } = mockJpegSave(
    ...Array<number>(3).fill(mobileChatAttachmentMaxImageBytes + 1),
  );
  getDocumentAsync.mockResolvedValueOnce({
    canceled: false,
    assets: [asset("large.heic", "image/heic", new Uint8Array([1]))],
  });
  expect(await pickComposerAttachments([])).toEqual({
    items: [],
    warning: "图片压缩后仍超过 1 MiB。",
  });
  expect(saveAsync).toHaveBeenCalledTimes(3);
  expect(savedUris.every((uri) => !files.has(uri))).toBe(true);
  expect(releaseImage).toHaveBeenCalledOnce();
  expect(releaseContext).toHaveBeenCalledOnce();
});

test("zero-byte documents round trip through upload, history and live progress, unlike empty images", () => {
  for (const [name, mimeType, valid] of [
    ["empty.txt", "text/plain", true],
    ["empty.bin", "application/octet-stream", true],
    ["empty.png", "image/png", false],
    ["empty.gif", "image/gif", false],
  ] as const) {
    const attachment = { name, mimeType, bytes: 0 };
    expect(isMobileChatAttachments([{ name, mimeType, base64: "" }])).toBe(valid);
    expect(isMobileMessageAttachment(attachment)).toBe(valid);
    expect(
      isProgress({
        status: "completed",
        reply: "",
        timeline: [{ id: "reply", role: "assistant", text: "", attachments: [attachment] }],
      }),
    ).toBe(valid);
  }
});

test("never uses executable names or renamed firmware for a mobile attachment preview", () => {
  const base64 = fromByteArray(new TextEncoder().encode(":00000001FF"));
  expect(
    attachmentTextPreview({ name: "renamed.txt", mimeType: "text/plain", base64 }),
  ).toBeUndefined();
  expect(
    attachmentTextPreview({ name: "update.HEX", mimeType: "text/plain", base64: "QUJD" }),
  ).toBeUndefined();
  expect(
    attachmentDataUrl({ name: "update.exe", mimeType: "image/jpeg", base64: "/9j/" }),
  ).toBeUndefined();
});
