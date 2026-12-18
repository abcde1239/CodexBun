import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assets as installers } from "../packages/update-protocol/index.ts";
import { extensionZip, installerZip, verifyReleaseArchives } from "./release-archives.mjs";

// Only these assets belong to the public release, never the entire build directory.
const assets = [
  ["android", installers.android],
  ["extension", extensionZip],
  ["windows", installers.windows],
  ["windows", installerZip],
];

// A local single-platform build may not have the other platforms yet. The
// standalone release command always requires the complete set.
export async function collectReleaseAssets(directory, target = "release") {
  if (!["release", "windows", "android", "extension"].includes(target))
    throw Error("Unknown target");
  const files = new Map();
  const stats = new Map();
  for (const [platform, name] of assets) {
    const file = join(directory, name);
    const before = await lstat(file).catch((error) => {
      if (error.code === "ENOENT" && target !== "release" && target !== platform) return null;
      throw error;
    });
    if (!before) continue;
    if (!before.isFile() || !before.size) throw Error(`Incomplete release asset: ${name}`);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    files.set(name, { bytes: before.size, sha256: hash.digest("hex") });
    stats.set(name, before);
  }
  // Recheck the whole set, including earlier files while the last one was being read.
  async function assertUnchanged() {
    for (const [name, before] of stats) {
      const after = await lstat(join(directory, name));
      if (
        !after.isFile() ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw Error(`Release asset changed during verification: ${name}`);
    }
  }
  async function writeChecksums() {
    await assertUnchanged();
    const rows = Array.from(files, ([name, file]) => `${file.sha256}  ${name}\n`);
    await replaceFile(join(directory, "CodexBun-SHA256.txt"), rows.join(""));
  }
  return { files, assertUnchanged, writeChecksums };
}

export async function writeReleaseChecksums(directory, target) {
  const snapshot = await collectReleaseAssets(directory, target);
  await snapshot.writeChecksums();
}

export async function replaceFile(output, data) {
  const temp = `${output}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, data, { flag: "wx" });
    await rename(temp, output);
  } finally {
    await rm(temp, { force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = fileURLToPath(new URL("../build/", import.meta.url));
  const snapshot = await collectReleaseAssets(directory);
  await verifyReleaseArchives(directory, snapshot.files);
  await snapshot.writeChecksums();
}
