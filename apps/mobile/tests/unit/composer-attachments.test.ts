import { expect, test, vi } from "vite-plus/test";
import { fromByteArray } from "base64-js";
import { attachmentTextPreview } from "../../src/shared/attachments/attachmentData";
import {
  isMobileChatAttachments,
  isMobileMessageAttachment,
  isProgress,
  mobileChatAttachmentMaxFileBytes,
  mobileChatAttachmentMaxImageBytes,
} from "@codexbun/mobile-protocol/chats";

const { getImageAsync, getDocumentAsync, files } = vi.hoisted(() => ({
  getImageAsync: vi.fn(),
  getDocumentAsync: vi.fn(),
  files: new Map<string, { chunks: Uint8Array[]; size: number }>(),
}));
vi.mock("expo-clipboard", () => ({ getImageAsync }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync }));
vi.mock("expo-image-manipulator", () => ({}));
vi.mock("expo-file-system", () => ({
  File: class {
    constructor(readonly uri: string) {}
    get size() {
      return files.get(this.uri)?.size ?? 3;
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
    "one.txt",
    "two.txt",
  ]);
  expect(result.warning).toBe("每条消息最多添加 4 个附件。");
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
