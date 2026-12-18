import { afterEach, expect, test, vi } from "vite-plus/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  mutateProjectFile,
  projectEntry,
  readProjectDirectory,
} from "@host/platform/files/projectFiles.ts";
import * as projectFiles from "@host/platform/files/projectFiles.ts";
import { projectFileIndex } from "@host/tools/files/projectIndex.ts";

let root = "";
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});
test("exclusive file lifecycle refuses overwrite, stale identity and revoked owners", async () => {
  root = await mkdtemp(join(tmpdir(), "cb-file-life-"));
  const current = vi.fn();
  await mutateProjectFile(root, { kind: "create", path: "one.txt", text: "one" }, current);
  await expect(
    mutateProjectFile(root, { kind: "create", path: "one.txt", text: "lost" }, current),
  ).rejects.toThrow("目标已存在");
  const one = await projectEntry(root, "one.txt");
  await writeFile(join(root, "two.txt"), "two");
  await expect(
    mutateProjectFile(
      root,
      { kind: "rename", path: "one.txt", destination: "two.txt", revision: one.revision },
      current,
    ),
  ).rejects.toThrow("目标已存在");
  expect(await readFile(join(root, "two.txt"), "utf8")).toBe("two");
  await writeFile(join(root, "one.txt"), "updated");
  await expect(
    mutateProjectFile(root, { kind: "delete", path: "one.txt", revision: one.revision }, current),
  ).rejects.toThrow("已变化");
  const fresh = await projectEntry(root, "one.txt");
  await expect(
    mutateProjectFile(
      root,
      { kind: "rename", path: "one.txt", destination: "fresh.txt", revision: fresh.revision },
      () => {
        throw Error("revoked");
      },
    ),
  ).rejects.toThrow();
  await mutateProjectFile(
    root,
    { kind: "rename", path: "one.txt", destination: "fresh.txt", revision: fresh.revision },
    current,
  );
  expect(await readFile(join(root, "fresh.txt"), "utf8")).toBe("updated");
  await mutateProjectFile(
    root,
    {
      kind: "delete",
      path: "fresh.txt",
      revision: (await projectEntry(root, "fresh.txt")).revision,
    },
    current,
  );
  await expect(readFile(join(root, "fresh.txt"))).rejects.toThrow();
  await expect(
    mutateProjectFile(root, { kind: "create", path: "../escape", text: "no" }, current),
  ).rejects.toThrow();
});

test("tree and content index reach files after the old 200 entry cutoff and refresh removals", async () => {
  root = await mkdtemp(join(tmpdir(), "cb-file-index-"));
  const project = join(root, "project"),
    { mkdir } = await import("node:fs/promises");
  await mkdir(project);
  await Promise.all(
    Array.from({ length: 225 }, (_, index) =>
      writeFile(join(project, `file-${String(index).padStart(3, "0")}.txt`), `searchable ${index}`),
    ),
  );
  await writeFile(join(project, ".env"), "excluded-secret");
  const first = await readProjectDirectory(project, "");
  expect(first.nextCursor).toBe(200);
  const second = await readProjectDirectory(project, "", first.nextCursor);
  expect(new Set([...first.entries, ...second.entries].map((row) => row.relativePath)).size).toBe(
    225,
  );
  const controller = new AbortController(),
    index = projectFileIndex(join(root, "index"), controller.signal);
  try {
    const page = await index.search(project, "searchable", true);
    expect(page.total).toBe(225);
    expect(page.nextCursor).toBe(200);
    expect(await index.search(project, "searchable", true, 225)).toMatchObject({
      matches: [],
      total: 225,
    });
    expect(await index.search(project, "not-present-anywhere", false)).toMatchObject({
      matches: [],
      total: 0,
    });
    const last = await index.search(project, "searchable", true, page.nextCursor);
    expect(last.matches).toHaveLength(25);
    expect(last.matches.at(-1)?.path).toBe("file-224.txt");
    expect((await index.search(project, "excluded-secret", true)).total).toBe(0);
    await rm(join(project, "file-224.txt"));
    index.invalidate(project);
    expect((await index.search(project, "searchable", true)).total).toBe(224);
  } finally {
    controller.abort();
    await index.close();
  }
});

test.each([false, true])(
  "retains an invalidation from a different window during a scan (first window closes: %s)",
  async (closes) => {
    root = await mkdtemp(join(tmpdir(), "cb-file-index-race-"));
    const { mkdir } = await import("node:fs/promises");
    const project = join(root, "project");
    const path = join(project, "source.txt");
    await mkdir(project);
    await writeFile(path, "old contents");
    const base = join(root, "index");
    const first = projectFileIndex(base, new AbortController().signal);
    const second = projectFileIndex(base, new AbortController().signal);
    const captured = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const readProjectFile = projectFiles.readProjectFile;
    const read = vi
      .spyOn(projectFiles, "readProjectFile")
      .mockImplementationOnce(async (...args) => {
        const old = await readProjectFile(...args);
        captured.resolve();
        await release.promise;
        return old;
      });
    try {
      // Attach both handlers before any cancellation can settle the first request.
      const original = first.search(project, "new", true).then(
        (value) => value.matches,
        (error: unknown) => error,
      );
      await captured.promise;
      await writeFile(path, "new contents from another window");
      second.invalidate(project);
      const joined = second.search(project, "new", true);
      if (closes) void first.close();
      release.resolve();

      const matches = [
        { path: "source.txt", line: 1, preview: "new contents from another window" },
      ];
      if (closes) expect(await original).toMatchObject({ name: "AbortError" });
      else expect(await original).toEqual(matches);
      expect((await joined).matches).toEqual(matches);
      expect((await second.search(project, "old", true)).matches).toEqual([]);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      release.resolve();
      await Promise.all([first.close(), second.close()]);
      read.mockRestore();
    }
  },
);
