import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assets } from "../packages/update-protocol/index.ts";
import { assertPublicAssets } from "./package-environment.mjs";

export const extensionZip = "CodexBun-Chromium-Extension.zip";
export const installerZip = assets.windows.replace(/\.exe$/, ".zip");

// Use the desktop workspace's pinned archive dependencies, not a global ZIP tool.
const requireDesktop = createRequire(new URL("../apps/desktop/package.json", import.meta.url));
const extension = fileURLToPath(new URL("../apps/chromium-extension/", import.meta.url));

function extensionFiles(source) {
  assertPublicAssets(source);
  // Match the unpacked Windows integration. Never include the whole source directory.
  const names = [
    "manifest.json",
    "worker.mjs",
    "document.mjs",
    "popup.html",
    "popup.css",
    "popup.mjs",
    "_locales/en/messages.json",
    "_locales/zh_CN/messages.json",
    "icons/16.png",
    "icons/24.png",
    "icons/32.png",
    "icons/48.png",
    "icons/128.png",
  ];
  return names.map((name) => {
    const data = readFileSync(join(source, name));
    if (!data.length) throw Error(`Empty extension file: ${name}`);
    return [name, data];
  });
}

export function extensionArchive(source = extension) {
  const { zipSync } = requireDesktop("fflate");
  // ZIP encodes local calendar fields. Fix these and the entry order for identical inputs.
  return zipSync(Object.fromEntries(extensionFiles(source)), { mtime: new Date(2000, 0, 1) });
}

async function checkZip(path, expected) {
  const { openPromise } = requireDesktop("yauzl");
  const zip = await openPromise(path, { strictFileNames: true });
  for await (const entry of zip.eachEntry()) {
    const file = expected.get(entry.fileName);
    const symlink = entry.externalFileAttributes >>> 28 === 0xa; // Unix file type S_IFLNK
    if (!file || symlink) throw Error(`Unexpected ZIP entry in ${path}: ${entry.fileName}`);
    if (file.bytes !== entry.uncompressedSize)
      throw Error(
        `Stale ZIP entry in ${path}: ${entry.fileName} (${entry.uncompressedSize} bytes, expected ${file.bytes})`,
      );
    const hash = createHash("sha256");
    for await (const chunk of await zip.openReadStreamPromise(entry)) hash.update(chunk);
    if (hash.digest("hex") !== file.sha256)
      throw Error(`Stale ZIP entry in ${path}: ${entry.fileName}`);
    expected.delete(entry.fileName);
  }
  if (expected.size)
    throw Error(`Missing ZIP entries in ${path}: ${[...expected.keys()].join(", ")}`);
}

export async function verifyReleaseArchives(directory, files, source = extension) {
  const installer = assets.windows;
  await checkZip(join(directory, installerZip), new Map([[installer, files.get(installer)]]));
  const expected = new Map(
    extensionFiles(source).map(([name, data]) => [
      name,
      {
        bytes: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
      },
    ]),
  );
  await checkZip(join(directory, extensionZip), expected);
}
