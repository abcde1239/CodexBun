import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { writeReleaseChecksums } from "../../../../../scripts/release-checksums.mjs";

test("release checksums follow replaced binaries, never private or unrelated files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codexbun-checksums-"));
  const files = [
    "CodexBun-Android.apk",
    "CodexBun-Chromium-Extension.zip",
    "CodexBun-Windows-x64-Setup.exe",
    "CodexBun-Windows-x64-Setup.zip",
  ];
  const list = join(dir, "CodexBun-SHA256.txt");
  const expected = (names) =>
    names
      .map(
        (name) =>
          createHash("sha256")
            .update(readFileSync(join(dir, name)))
            .digest("hex") +
          "  " +
          name +
          "\n",
      )
      .join("");
  try {
    mkdirSync(join(dir, "theme"));
    writeFileSync(join(dir, "theme", "private.codexbun-theme"), "private");
    writeFileSync(join(dir, "unrelated.exe"), "unrelated");
    writeFileSync(join(dir, files[0]), "first");
    await expect(writeReleaseChecksums(dir)).rejects.toThrow();
    expect(() => readFileSync(list)).toThrow();
    await writeReleaseChecksums(dir, "android");
    expect(readFileSync(list, "utf8")).toBe(expected(files.slice(0, 1)));
    for (const name of files) writeFileSync(join(dir, name), name);
    await writeReleaseChecksums(dir);
    expect(readFileSync(list, "utf8")).toBe(expected(files));
    writeFileSync(join(dir, files[2]), "new installer");
    await writeReleaseChecksums(dir, "windows");
    expect(readFileSync(list, "utf8")).toBe(expected(files));
    writeFileSync(join(dir, files[3]), "");
    await expect(writeReleaseChecksums(dir, "windows")).rejects.toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
