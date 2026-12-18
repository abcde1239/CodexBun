import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertPublicAssets, releaseEnvironment } from "./package-environment.mjs";
import { extensionArchive, extensionZip } from "./release-archives.mjs";
import { replaceFile, writeReleaseChecksums } from "./release-checksums.mjs";

const arm64Only = process.argv[2] === "android-arm64";
const target = arm64Only ? "android" : process.argv[2];
if (!["android", "windows", "extension", "dev"].includes(target))
  throw new Error("Expected android, android-arm64, windows, extension or dev.");
const root = fileURLToPath(new URL("../", import.meta.url));
const env = releaseEnvironment(target);
const output = join(root, "build");
const desktop = join(root, "apps/desktop");
const mobile = join(root, "apps/mobile");
if (target === "android") {
  assertPublicAssets(join(mobile, "android/app/src"));
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      join(mobile, "scripts/build-signed-apk.ps1"),
      ...(arm64Only ? ["-Arm64Only"] : []),
      ...(process.argv[3] ? ["-SigningDirectory", resolve(process.argv[3])] : []),
    ],
    { cwd: mobile, env, stdio: "inherit" },
  );
} else if (target !== "extension") {
  const vp = (...args) =>
    execFileSync(process.execPath, [resolve(root, "node_modules/vite-plus/bin/vp"), ...args], {
      cwd: desktop,
      env,
      stdio: "inherit",
    });
  assertPublicAssets(join(desktop, "public"));
  assertPublicAssets(join(root, "asset/pets/bun"));
  assertPublicAssets(join(root, "asset/pets/codexbun"));
  vp("run", "--no-cache", "build");
  vp("run", "--no-cache", "build:notification");
  assertPublicAssets(join(desktop, "dist"));
  vp("exec", "electrobun", "build", target === "windows" ? "--env=stable" : "--env=dev");
  if (target === "windows") vp("run", "--no-cache", "windows:installer");
}

if (target === "windows" || target === "extension") {
  mkdirSync(output, { recursive: true });
  await replaceFile(join(output, extensionZip), extensionArchive());
}

if (target !== "dev" && !arm64Only) await writeReleaseChecksums(output, target);
