import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { prunePackages } from "../../../../../scripts/prune-packages.mjs";

test("only completed platform releases retire their older installers", () => {
  const dir = mkdtempSync(join(tmpdir(), "codexbun-package-cleanup-"));
  const current = "CodexBun-Android.apk";
  const apk = "CodexBun-Android-v0.1.3-20261206-2116.apk";
  const setup = "CodexBun-Windows-x64-Setup";
  const oldExe = setup + "-v1.0.exe";
  const sdk = "Android-SDK-Windows-x64-API37.zip";
  const folder = "CodexBun-Android-v1.2.0.apk";
  const write = (name, text = "package") => writeFileSync(join(dir, name), text);
  try {
    mkdirSync(join(dir, folder));
    for (const name of [apk, oldExe, sdk, setup + ".exe"]) write(name);
    write(current, "");
    expect(() => prunePackages(dir, "android")).toThrow();
    expect(() => prunePackages(dir, "windows")).toThrow();
    expect(readdirSync(dir)).toEqual(expect.arrayContaining([apk, oldExe]));
    write(current);
    prunePackages(dir, "android");
    expect(readdirSync(dir)).not.toContain(apk);
    expect(readdirSync(dir)).toContain(oldExe);
    write(setup + ".zip");
    prunePackages(dir, "windows");
    expect(readdirSync(dir).sort()).toEqual(
      [current, sdk, folder, setup + ".exe", setup + ".zip"].sort(),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
