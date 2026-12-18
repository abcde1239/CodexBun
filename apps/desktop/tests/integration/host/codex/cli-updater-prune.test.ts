import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";

describe.skipIf(process.platform !== "win32")("Windows release retirement", () => {
  let base: string;
  let data: string;
  let versions: string;
  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "codexbun-prune-"));
    data = join(base, "app");
    versions = join(data, "codex-cli-updater", "versions");
    await mkdir(join(data, "codex-cli-updater"), { recursive: true });
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });
  async function prune(keep: string[], protectedPaths: string[]) {
    // The desktop host uses Bun's Win32 FFI. Exercise the native sharing checks in that runtime.
    const module = new URL("../../../../src/host/codex/runtime/cliUpdaterPrune.ts", import.meta.url)
      .href;
    await promisify(execFile)(
      "bun",
      [
        "--no-env-file",
        "-e",
        `const {pruneReleases} = await import(${JSON.stringify(module)}); await pruneReleases(...JSON.parse(process.argv[1]));`,
        JSON.stringify([data, keep, protectedPaths]),
      ],
      { windowsHide: true, timeout: 10_000 },
    );
  }
  test("refuses a versions junction outside app data", async () => {
    const external = join(base, "external");
    const name = `0.0.1-${randomUUID()}`;
    await mkdir(join(external, name), { recursive: true });
    await writeFile(join(external, name, "companion"), "external");
    await symlink(external, versions, "junction");
    await prune([], []);
    expect(await readFile(join(external, name, "companion"), "utf8")).toBe("external");
  });
  test("retains selected, previous, pinned and busy trees, then retires the entire idle tree", async () => {
    const names = Array.from({ length: 5 }, (_, i) => `0.0.${i}-${randomUUID()}`);
    for (const name of names) {
      await mkdir(join(versions, name, "bin"), { recursive: true });
      await writeFile(join(versions, name, "companion"), name);
      await writeFile(join(versions, name, "bin", "codex.exe"), "fixture");
    }
    const busy = join(versions, names[3], "bin", "codex.exe");
    await copyFile(join(process.env.SystemRoot!, "System32", "ping.exe"), busy);
    const child = spawn(busy, ["-n", "60", "127.0.0.1"], { windowsHide: true, stdio: "ignore" });
    const pins = [join(versions, names[2], "bin", "codex.exe")];
    try {
      await once(child, "spawn");
      await prune(names.slice(0, 2), pins);
      for (const name of names.slice(0, 4))
        expect(await readFile(join(versions, name, "companion"), "utf8")).toBe(name);
      await expect(stat(join(versions, names[4]))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (child.exitCode === null && child.pid) {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
    }
    // Windows can briefly retain the image mapping after the child exit event.
    // Each retry represents a fresh startup; the same protected releases still apply.
    await expect
      .poll(
        async () => {
          await prune(names.slice(0, 2), pins);
          return Promise.all(
            [names[3], `retired-${names[3]}`].map((name) =>
              stat(join(versions, name)).then(
                () => true,
                (error: NodeJS.ErrnoException) => {
                  if (error.code !== "ENOENT") throw error;
                  return false;
                },
              ),
            ),
          );
        },
        { timeout: 4000 },
      )
      .toEqual([false, false]);
  }, 15_000);
});
