import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  linkSync,
  renameSync,
  rmSync,
  symlinkSync,
  existsSync,
  utimesSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { createArchivedStorageCleanup } from "@host/workspace/localChat/archivedStorageCleanup";
import {
  allocateScratch,
  createProjectlessDirectoryStore,
  listLocalChats,
  setLocalChatArchived,
} from "@host/workspace/localChat/localScratch";
import { localChatLease } from "@host/workspace/localChat/localChatLease";
import type { ArchivedStorageResult } from "@shared/settings/deviceStorage";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-archive-test-")));
  roots.push(root);
  const userData = join(root, "app"),
    base = join(userData, "local-chats");
  const shared = join(root, "codex"),
    id = randomUUID();
  const old = new Date(Date.now() - 190 * 86400000);
  const scratch = allocateScratch(base, () => []);
  scratch.bind(id, "Session");
  const cwd = scratch.cwd();
  expect(() => setLocalChatArchived(base, id, true)).toThrow(/切换/);
  scratch.dispose();
  const index = join(base, id + ".json");
  const record = JSON.parse(readFileSync(index, "utf8"));
  writeFileSync(index, JSON.stringify({ ...record, updatedAt: old.getTime() }));
  setLocalChatArchived(base, id, true);
  const marker = join(base, id + ".archived");
  utimesSync(marker, old, old);
  const ctx = {
    userData,
    idle: (_id: string) => true,
    codexHome: () => shared,
    registeredPaths: (): string[] => [],
  };
  const manage = createArchivedStorageCleanup(ctx);
  function file(path: string, data = "test") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    utimesSync(path, old, old);
    return path;
  }
  const preview = async () => {
    const result = await manage({ action: "inspect", days: 90 });
    expect(result.status).toBe("preview");
    return result as Extract<ArchivedStorageResult, { status: "preview" }>;
  };
  const dispose = (p: Awaited<ReturnType<typeof preview>>, keys = p.files.map((f) => f.key)) =>
    manage({ action: "dispose", version: p.version, keys });
  return { root, base, cwd, id, ctx, shared, file, preview, dispose, index, marker };
}

test("deletes only selected nested scratch files and preserves registry, shared history, links and repositories", async () => {
  const f = fixture();
  const indexBytes = readFileSync(f.index);
  const a = f.file(join(f.cwd, "outputs", "report.docx"), "report");
  const b = f.file(join(f.cwd, "outputs", "keep.txt"));
  const history = f.file(join(f.shared, "archived_sessions", "rollout-old.jsonl"));
  const repo = f.file(join(f.cwd, "cloned", "src", "source.ts"));
  mkdirSync(join(f.cwd, "cloned", ".git"));
  symlinkSync(f.shared, join(f.cwd, "redirect"), process.platform === "win32" ? "junction" : "dir");
  linkSync(history, join(f.cwd, "hardlink.jsonl"));
  writeFileSync(join(f.cwd, "fresh.txt"), "fresh");
  const p = await f.preview();
  expect(p.files.map((r) => r.name).sort()).toEqual(["outputs/keep.txt", "outputs/report.docx"]);
  const selection = [p.files.find((r) => r.name.endsWith(".docx"))!.key];
  expect(await f.dispose(p, selection)).toMatchObject({ deleted: 1, bytes: 6, failed: [] });
  expect(await f.dispose(p, selection)).toEqual({ status: "changed" });
  expect(existsSync(a)).toBe(false);
  for (const preserved of [b, history, repo, f.marker]) expect(existsSync(preserved)).toBe(true);
  expect(readFileSync(f.index)).toEqual(indexBytes);
  expect(listLocalChats(f.base, true)).toMatchObject([{ id: f.id, title: "Session" }]);
  setLocalChatArchived(f.base, f.id, false);
  const restored = allocateScratch(f.base, () => [], f.id);
  try {
    expect(restored.cwd()).toBe(f.cwd);
  } finally {
    restored.dispose();
  }
});

test.each([
  "restore",
  "activity",
  "replace",
  "junction",
  "shared-alias",
  "register-project",
  "duplicate-owner",
  "lease",
  "unknown-key",
  "preview-replacement",
] as const)(
  "rejects stale or invalid selection before removing its first file: %s",
  async (change) => {
    const f = fixture();
    const a = f.file(join(f.cwd, "good.txt")),
      b = f.file(join(f.cwd, "nested", "later.txt"));
    const p = await f.preview();
    let release: (() => void) | undefined;
    switch (change) {
      case "restore":
        setLocalChatArchived(f.base, f.id, false);
        break;
      case "activity":
        f.ctx.idle = () => false;
        break;
      case "replace":
        renameSync(b, b + ".old");
        f.file(b);
        break;
      case "junction":
        renameSync(dirname(b), dirname(b) + ".old");
        f.file(join(f.shared, "later.txt"));
        symlinkSync(f.shared, dirname(b), process.platform === "win32" ? "junction" : "dir");
        break;
      case "shared-alias":
        symlinkSync(f.base, f.shared, process.platform === "win32" ? "junction" : "dir");
        break;
      case "register-project":
        f.ctx.registeredPaths = () => [f.cwd];
        break;
      case "duplicate-owner": {
        const other = randomUUID();
        writeFileSync(
          join(f.base, other + ".json"),
          JSON.stringify({ ...JSON.parse(readFileSync(f.index, "utf8")), id: other }),
        );
        break;
      }
      case "lease":
        release = localChatLease(f.base, f.id, "activity");
        break;
      case "unknown-key":
        p.files[1]!.key = "../outside";
        break;
      case "preview-replacement":
        await f.preview();
        break;
    }
    try {
      expect(await f.dispose(p)).toEqual({ status: "changed" });
      expect(readFileSync(a, "utf8")).toBe("test");
      expect(readFileSync(b, "utf8")).toBe("test");
    } finally {
      release?.();
    }
  },
);

test("recently archived or active chats have no candidates", async () => {
  const f = fixture();
  f.file(join(f.cwd, "a.txt"));
  f.ctx.idle = () => false;
  expect((await f.preview()).files).toEqual([]);
  f.ctx.idle = () => true;
  utimesSync(f.marker, new Date(), new Date());
  expect((await f.preview()).files).toEqual([]);
});

test("previews and deletes only the registered external chat after its default changes", async () => {
  const f = fixture();
  const parent = join(f.root, "custom");
  mkdirSync(parent);
  const settings = createProjectlessDirectoryStore(
    f.base,
    () => [],
    async () => [parent],
  );
  const selected = await settings.choose({ mode: "custom", revision: settings.read().revision });
  const id = randomUUID();
  const scratch = allocateScratch(f.base, () => []);
  const cwd = scratch.cwd();
  scratch.bind(id, "外部工作文件");
  scratch.dispose();
  await settings.choose({ mode: "default", revision: selected.revision });
  const index = join(f.base, id + ".json"),
    marker = join(f.base, id + ".archived");
  const old = new Date(Date.now() - 190 * 86400000);
  writeFileSync(
    index,
    JSON.stringify({ ...JSON.parse(readFileSync(index, "utf8")), updatedAt: old.getTime() }),
  );
  setLocalChatArchived(f.base, id, true);
  utimesSync(marker, old, old);
  const file = f.file(join(cwd, "old.txt"));
  const keep = f.file(join(parent, "unrelated.txt"));
  const p = await f.preview();
  expect(p.files.map((r) => r.name)).toEqual(["old.txt"]);
  f.ctx.registeredPaths = () => [cwd];
  expect(await f.dispose(p)).toEqual({ status: "changed" });
  expect(existsSync(file)).toBe(true);
  f.ctx.registeredPaths = () => [];
  expect(await f.dispose(await f.preview())).toMatchObject({ deleted: 1, failed: [] });
  expect(existsSync(file)).toBe(false);
  for (const p of [index, marker, keep, cwd]) expect(existsSync(p)).toBe(true);
});

test("reports an individual late failure and keeps successful disposal receipts", async () => {
  const f = fixture();
  f.file(join(f.cwd, "a.txt"));
  f.file(join(f.cwd, "b.txt"));
  const p = await f.preview();
  // Two preflight checks, then one immediate check per file.
  let reads = 0;
  f.ctx.idle = () => ++reads !== 4;
  const r = await f.dispose(p);
  expect(r).toMatchObject({
    status: "disposed",
    deleted: 1,
    bytes: 4,
    failed: [expect.any(String)],
  });
  expect((await f.preview()).files).toHaveLength(1);
});
