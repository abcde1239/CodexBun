import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unzipSync, zipSync } from "fflate";
import { expect, test } from "vite-plus/test";
import { assets } from "../../../../../packages/update-protocol/index.ts";
import {
  extensionArchive,
  extensionZip,
  installerZip,
  verifyReleaseArchives,
} from "../../../../../scripts/release-archives.mjs";
import { collectReleaseAssets } from "../../../../../scripts/release-checksums.mjs";
import { createRelease } from "../../../../../scripts/release-manifest.mjs";

test("release ZIPs contain only the matching installer and unpacked extension runtime", async () => {
  const dir = mkdtempSync(join(tmpdir(), "codexbun-release-archives-"));
  const source = join(dir, "fixture");
  const names = [
    "manifest.json",
    "worker.mjs",
    "document.mjs",
    "popup.html",
    "popup.css",
    "popup.mjs",
    "_locales/en/messages.json",
    "_locales/zh_CN/messages.json",
    ...[16, 24, 32, 48, 128].map((size) => `icons/${size}.png`),
  ];
  const write = (name, data) => writeFileSync(join(dir, name), data);
  try {
    for (const name of [...names, "README.md", "scratch.txt"]) {
      const file = join(source, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, name);
    }
    const zip = extensionArchive(source);
    const members = unzipSync(zip);
    expect(Object.keys(members).sort()).toEqual(names.sort());
    expect(zip).toEqual(zipSync(members, { mtime: new Date(2000, 0, 1) }));
    write(extensionZip, zip);
    const partial = await collectReleaseAssets(dir, "extension");
    expect([...partial.files.keys()]).toEqual([extensionZip]);
    write(assets.windows, "new");
    write(assets.android, "apk");
    const setup = (text) => zipSync({ [assets.windows]: Buffer.from(text) });
    write(installerZip, setup("new"));
    const check = async () => {
      const snapshot = await collectReleaseAssets(dir);
      await verifyReleaseArchives(dir, snapshot.files, source);
      return snapshot;
    };
    const snapshot = await check();
    write(installerZip, setup("old"));
    await expect(check()).rejects.toThrow("Stale ZIP entry");
    write(installerZip, setup("new"));
    write(extensionZip, zipSync({ ...members, "extra.txt": Buffer.from("extra") }));
    await expect(check()).rejects.toThrow("Unexpected ZIP entry");
    delete members["worker.mjs"];
    write(extensionZip, zipSync(members));
    await expect(check()).rejects.toThrow("Missing ZIP entries");
    write(extensionZip, zip);
    writeFileSync(join(source, "popup.mjs"), "stale.mjs");
    await expect(check()).rejects.toThrow("Stale ZIP entry");
    write("CodexBun-SHA256.txt", "prior");
    write(assets.android, "changed");
    await expect(snapshot.writeChecksums()).rejects.toThrow("changed during verification");
    expect(readFileSync(join(dir, "CodexBun-SHA256.txt"), "utf8")).toBe("prior");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only changed application bytes with an advanced version can move to a new tag", () => {
  const files = new Map([
    [assets.windows, { bytes: 3, sha256: "a".repeat(64) }],
    [assets.android, { bytes: 4, sha256: "b".repeat(64) }],
  ]);
  const desktop = { version: "1.0.0" };
  const expo = { version: "1.1.0", android: { package: "dev.codexbun.companion", versionCode: 2 } };
  const previous = createRelease({ tag: "v1.0.0", files, desktop, expo });
  const next = () => createRelease({ tag: "v1.0.1", previous, files, desktop, expo });
  expect(next).toThrow("Neither application changed");
  desktop.version = "1.0.1";
  expect(next).toThrow("Cannot relabel");
  files.set(assets.windows, { bytes: 5, sha256: "c".repeat(64) });
  expect(next().windows.tag).toBe("v1.0.1");
  expect(next().android).toEqual(previous.android);
  expo.android.versionCode++;
  expect(next).toThrow("Cannot relabel");
  expo.android.versionCode--;
  files.set(assets.android, { bytes: 6, sha256: "d".repeat(64) });
  expect(next).toThrow("need a new version");
  expo.android.versionCode++;
  expect(next().android.versionCode).toBe(3);
});
