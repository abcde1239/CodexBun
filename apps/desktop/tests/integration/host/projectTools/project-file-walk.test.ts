import { expect, test, vi } from "vite-plus/test";
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { walkProjectFiles } from "@host/platform/files/projectFiles";

const { beforeLstat } = vi.hoisted(() => ({
  beforeLstat: vi.fn<(path: string) => Promise<void>>(),
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async lstat(...args: Parameters<typeof fs.lstat>) {
      await beforeLstat(String(args[0]));
      return fs.lstat(...args);
    },
  };
});

async function collect<T>(rows: AsyncIterable<T>) {
  const result: T[] = [];
  for await (const row of rows) result.push(row);
  return result;
}

test("the path-only walk validates bounded batches in enumeration order and drains them on abort", async () => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), "codexbun-path-walk-")));
  const cwd = join(sandbox, "project");
  const release = Promise.withResolvers<void>();
  try {
    const names = Array.from({ length: 29 }, (_, i) => `file-${String(i).padStart(2, "0")}.txt`);
    await Promise.all(["src", "dist"].map((dir) => mkdir(join(cwd, dir), { recursive: true })));
    await mkdir(join(sandbox, "outside"));
    const outside = join(sandbox, "outside", "external.txt");
    await Promise.all([
      ...names.map((name) => writeFile(join(cwd, name), "")),
      writeFile(join(cwd, "src", "nested.txt"), ""),
      writeFile(join(cwd, "dist", "excluded.txt"), ""),
      writeFile(join(cwd, ".env"), ""),
      writeFile(outside, ""),
    ]);
    await link(outside, join(cwd, "hard-link.txt"));
    await symlink(join(sandbox, "outside"), join(cwd, "redirect"), "junction");
    const signal = new AbortController().signal;
    const sequential = await collect(walkProjectFiles(cwd, signal));
    expect(sequential.map(({ path }) => path).sort()).toEqual([...names, "src/nested.txt"].sort());
    expect(sequential.every(({ revision }) => Boolean(revision))).toBe(true);

    const rootFile = (path: string) =>
      dirname(path) === cwd &&
      (names.includes(basename(path)) || basename(path) === "hard-link.txt");
    beforeLstat.mockImplementation(async (path) => {
      if (!rootFile(path)) return;
      // Complete some later entries before their earlier peers.
      if (path.endsWith("0.txt")) await new Promise((resolve) => setTimeout(resolve, 12));
    });
    const paths = await collect(walkProjectFiles(cwd, signal, "paths"));
    expect(paths).toEqual(sequential.map(({ path }) => ({ path })));

    const controller = new AbortController();
    let active = 0;
    let started = 0;
    beforeLstat.mockImplementation(async (path) => {
      if (!rootFile(path)) return;
      started++;
      active++;
      await release.promise;
      active--;
    });
    const aborted = collect(walkProjectFiles(cwd, controller.signal, "paths")).then(
      () => new Error("expected the walk to abort"),
      (error: unknown) => error,
    );
    try {
      await vi.waitFor(() => expect(started).toBe(12), { timeout: 1000 });
      controller.abort();
    } finally {
      release.resolve();
      await aborted;
    }
    expect(await aborted).toBe(controller.signal.reason);
    expect(started).toBe(12);
    expect(active).toBe(0);
  } finally {
    beforeLstat.mockReset();
    await rm(sandbox, { recursive: true, force: true });
  }
});
