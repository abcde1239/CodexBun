import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { listEnvironmentFiles } from "@host/workspace/localChat/localPreparation.ts";
const hook = vi.hoisted(() => ({ beforeOpen: undefined as undefined | (() => Promise<void>) }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    opendir: async (path: string) => {
      await hook.beforeOpen?.();
      return fs.opendir(path);
    },
  };
});
test("discards the entire environment listing if a physical directory is replaced after inspection", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codexbun-env-list-")));
  const directory = join(root, ".codex", "environments");
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "original.toml"), "");
    hook.beforeOpen = async () => {
      await rename(directory, directory + "-original");
      await mkdir(directory);
      await writeFile(join(directory, "replacement.toml"), "");
    };
    await expect(listEnvironmentFiles(root)).rejects.toThrow("目录已更改");
  } finally {
    hook.beforeOpen = undefined;
    await rm(root, { force: true, recursive: true });
  }
});
