import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vite-plus/test";

test("a theme survives moving the original image and imports into a fresh profile", async () => {
  const dir = await mkdtemp(join(tmpdir(), "codexbun-theme-"));
  try {
    await promisify(execFile)(
      "bun",
      [fileURLToPath(new URL("./wallpaper-theme-roundtrip.bun.ts", import.meta.url)), dir],
      { cwd: fileURLToPath(new URL("../../../../", import.meta.url)), timeout: 12_000 },
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 15_000);
