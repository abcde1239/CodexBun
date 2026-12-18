import { afterEach, expect, test } from "vite-plus/test";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProjectFile, saveProjectText } from "@host/platform/files/projectFiles.ts";
import { projectFileIndex } from "@host/tools/files/projectIndex.ts";
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-edit-")));
  roots.push(root);
  await mkdir(join(root, "nested"));
  await writeFile(join(root, "nested", "中文.txt"), "needle\r\n第二行\r\n");
  return root;
}
test("finds unopened nested files and content lines while excluding private and generated files", async () => {
  const root = await fixture();
  await writeFile(join(root, ".env"), "needle");
  await writeFile(join(root, "Été.txt"), "first\nÉté");
  await mkdir(join(root, "node_modules"));
  await writeFile(join(root, "node_modules", "ignored.txt"), "needle");
  const indexDir = await mkdtemp(join(tmpdir(), "codexbun-edit-index-"));
  roots.push(indexDir);
  const index = projectFileIndex(indexDir, new AbortController().signal);
  try {
    expect((await index.search(root, "été", false)).matches).toEqual([{ path: "Été.txt" }]);
    expect((await index.search(root, "été", true)).matches).toEqual([
      { path: "Été.txt", line: 2, preview: "Été" },
    ]);
    await expect(index.search(root, "first\nÉté", true)).rejects.toThrow("搜索条件");
    expect((await index.search(root, "中文", false)).matches).toEqual([
      { path: "nested/中文.txt" },
    ]);
    expect((await index.search(root, "needle", true)).matches).toEqual([
      { path: "nested/中文.txt", line: 1, preview: "needle" },
    ]);
  } finally {
    await index.close();
  }
});
test("saves literal UTF-8 and rejects an external edit or stale owner without overwriting bytes", async () => {
  const root = await fixture(),
    path = "nested/中文.txt",
    target = join(root, path);
  await saveProjectText(root, path, "needle\r\n第二行\r\n", "更新\n", () => {});
  expect(await readFile(target, "utf8")).toBe("更新\n");
  await writeFile(target, "外部更新");
  await expect(saveProjectText(root, path, "更新\n", "不能覆盖", () => {})).rejects.toThrow("变化");
  expect(await readFile(target, "utf8")).toBe("外部更新");
  await expect(
    saveProjectText(root, path, "外部更新", "不能保存", () => {
      throw new Error("stale");
    }),
  ).rejects.toThrow("stale");
  expect(await readFile(target, "utf8")).toBe("外部更新");
  expect(await readdir(join(root, "nested"))).toEqual(["中文.txt"]);
  await expect(saveProjectText(root, "../outside.txt", "", "no", () => {})).rejects.toThrow();
});
test("preserves a UTF-8 byte-order mark and CRLF while editing the decoded text", async () => {
  const root = await fixture(),
    path = "nested/中文.txt",
    target = join(root, path);
  await writeFile(target, "\uFEFF第一行\r\n");
  const before = await readProjectFile(root, path);
  expect(before.text).toBe("第一行\r\n");
  await saveProjectText(root, path, before.text, "第二行\r\n", () => {});
  expect(await readFile(target, "utf8")).toBe("\uFEFF第二行\r\n");
});
