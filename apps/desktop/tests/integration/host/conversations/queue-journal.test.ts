import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import { createQueueJournal } from "@host/workspace/turns/queueJournal.ts";
import { createMessageQueue } from "@host/workspace/turns/messageQueue.ts";

const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKXcAAAAASUVORK5CYII=";
let sandbox: string;
let root: string;
let workspace: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "codexbun-queue-"));
  root = join(sandbox, "journal");
  workspace = join(sandbox, "workspace");
  mkdirSync(workspace);
  workspace = realpathSync.native(workspace);
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

function row(id: string, threadId = "thread"): DurableQueueRow {
  return {
    id,
    origin: { workspacePath: workspace, threadId, turnId: "turn", requestId: `request-${id}` },
    text: id,
    images: [],
  };
}

function journalFiles() {
  return readdirSync(root).filter((name) => name.endsWith(".json"));
}

// Thread catalog coverage does not exercise queue payload recovery or the
// on-disk removal that must finish before the caller can send a recovered row.
test("reopens an image-only row without writing or consuming it, and persists take", () => {
  const journal = createQueueJournal(root);
  expect(journal.list(workspace, "thread")).toEqual([]);
  expect(existsSync(root)).toBe(false);
  const saved = { ...row("../queued"), text: "", images: [png], options: { effort: "high" } };
  journal.put({ ...saved, origin: { ...saved.origin, workspacePath: `${workspace}${sep}.` } });
  const files = journalFiles();
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^[a-f0-9]{64}\.json$/u);
  const file = join(root, files[0]!);
  const before = readFileSync(file);
  const reopened = createQueueJournal(root);
  const restored = reopened.list(workspace, "thread");
  expect(restored).toEqual([saved]);
  restored[0]!.images.pop();
  restored[0]!.origin.turnId = "changed";
  restored[0]!.options!.effort = "low";
  expect(reopened.list(workspace, "thread")).toEqual([saved]);
  expect(readFileSync(file)).toEqual(before);
  expect(reopened.take(workspace, "thread", saved.id)).toEqual(saved);
  const again = createQueueJournal(root);
  expect(again.list(workspace, "thread")).toEqual([]);
  expect(() => again.take(workspace, "thread", saved.id)).toThrow("未找到");
});

test("recovers file-only queue payloads and rejects changed or path-bearing attachment replays", () => {
  const project = { path: workspace, name: "fixture" };
  const { origin } = row("file");
  const file = { name: "notes.txt", mimeType: "text/plain", base64: "aGVsbG8=" };
  const queued = {
    ...origin,
    queuedRequestId: "file",
    text: "",
    attachments: [file],
  };
  const first = createMessageQueue(root);
  first.enqueue(project, queued);
  first.clear();
  const reopened = createMessageQueue(root);
  expect(reopened.listRecovered(project, origin.threadId)).toMatchObject([
    { id: "file", text: "", images: [], attachments: [file] },
  ]);
  const restore = (attachments: NonNullable<DurableQueueRow["attachments"]>) =>
    reopened.reserveRecovered(project, origin.threadId, "file", "", [], undefined, attachments);
  expect(() => restore([])).toThrow();
  expect(() => restore([{ ...file, base64: "Y2hhbmdlZA==" }])).toThrow();

  const fileName = join(root, journalFiles()[0]!);
  const valid = readFileSync(fileName, "utf8");
  const corrupt = JSON.parse(valid);
  corrupt.rows[0].attachments[0].path = workspace;
  writeFileSync(fileName, JSON.stringify(corrupt));
  expect(() => reopened.listRecovered(project, origin.threadId)).toThrow();
  writeFileSync(fileName, valid);

  const restored = restore([file]);
  const dispatch = reopened.prepareDispatch(project, restored);
  dispatch.claim();
  dispatch.finishClaim(false);
  expect(restored.attachments).toEqual([file]);
  expect(reopened.listRecovered(project, origin.threadId)).toEqual([]);
});

test("persists order, edits, in-place puts and deletes across fresh instances", () => {
  const journal = createQueueJournal(root);
  for (const id of ["a", "b", "c"]) journal.put(row(id));
  const reopened = createQueueJournal(root);
  reopened.update(workspace, "thread", "a", { action: "up" });
  reopened.update(workspace, "thread", "a", { action: "down" });
  reopened.update(workspace, "thread", "c", { action: "up" });
  reopened.put({ ...row("c"), text: "替换" });
  reopened.update(workspace, "thread", "a", { action: "edit", text: "已编辑" });
  expect(
    createQueueJournal(root)
      .list(workspace, "thread")
      .map(({ id, text }) => [id, text]),
  ).toEqual([
    ["b", "b"],
    ["c", "替换"],
    ["a", "已编辑"],
  ]);
  reopened.remove(workspace, "thread", "c");
  reopened.remove(workspace, "thread", "c");
  expect(
    createQueueJournal(root)
      .list(workspace, "thread")
      .map(({ id }) => id),
  ).toEqual(["b", "a"]);
});

test("rejects corrupt or foreign snapshots without repairing or replacing them", () => {
  const journal = createQueueJournal(root);
  journal.put(row("same"));
  const [name] = journalFiles();
  const file = join(root, name!);
  const valid = readFileSync(file, "utf8");
  const otherWorkspace = join(sandbox, "other-workspace");
  mkdirSync(otherWorkspace);
  journal.put({ ...row("same"), origin: { ...row("same").origin, workspacePath: otherWorkspace } });
  const foreign = journalFiles().find((entry) => entry !== name)!;
  copyFileSync(join(root, foreign), file);
  expect(() => createQueueJournal(root).list(workspace, "thread")).toThrow("不属于当前会话");
  const original = row("same");
  const foreignRow = { ...original, origin: { ...original.origin, threadId: "other" } };
  for (const corrupt of [
    "{",
    JSON.stringify({
      version: 1,
      workspacePath: workspace,
      threadId: "thread",
      rows: [foreignRow],
    }),
    JSON.stringify({
      version: 1,
      workspacePath: workspace,
      threadId: "thread",
      rows: [original, original],
    }),
    valid.replace('"images":[]', '"images":["https://example.invalid/image.png"]'),
    valid.replace('"images":[]', '"images":[],"options":{"effort":null}'),
  ]) {
    writeFileSync(file, corrupt);
    const reopened = createQueueJournal(root);
    expect(() => reopened.list(workspace, "thread")).toThrow("队列日志损坏");
    expect(() => reopened.put(row("new"))).toThrow("队列日志损坏");
    expect(readFileSync(file, "utf8")).toBe(corrupt);
  }
  truncateSync(file, 8 * 1024 * 1024 + 1);
  expect(() => createQueueJournal(root).list(workspace, "thread")).toThrow("超出大小限制");
});

test("a held lock rejects mutations for its owner without blocking another thread", () => {
  const journal = createQueueJournal(root);
  journal.put(row("first"));
  const [name] = journalFiles();
  const lock = join(root, `${name}.lock`);
  mkdirSync(lock);
  const reopened = createQueueJournal(root);
  expect(() => reopened.take(workspace, "thread", "first")).toThrow("正在使用");
  expect(() => reopened.put(row("second"))).toThrow("正在使用");
  expect(reopened.list(workspace, "thread")).toEqual([row("first")]);
  expect(existsSync(lock)).toBe(true);
  reopened.put(row("second", "other-thread"));
  expect(reopened.list(workspace, "other-thread")).toEqual([row("second", "other-thread")]);
});

test("rejects invalid input and bounds the number of rows without changing saved data", () => {
  const journal = createQueueJournal(root);
  expect(() => journal.put({ ...row("a"), text: " \n" })).toThrow("须包含文字、图片或文件");
  expect(() => journal.put({ ...row("a"), options: { model: " " } })).toThrow("模型选项无效");
  expect(() => journal.put({ ...row("a"), images: ["data:image/png;base64,AAAA"] })).toThrow(
    "队列图片",
  );
  expect(() => journal.put({ ...row("a"), text: "字".repeat(22_000) })).toThrow("64 KiB");
  const rows = Array.from({ length: 32 }, (_, index) => row(`row-${index}`));
  for (const entry of rows) journal.put(entry);
  expect(() => journal.put(row("overflow"))).toThrow("最多保存 32 条");
  expect(() => journal.update(workspace, "thread", "row-0", { action: "edit", text: " " })).toThrow(
    "须包含文字、图片或文件",
  );
  expect(createQueueJournal(root).list(workspace, "thread")).toEqual(rows);
});
