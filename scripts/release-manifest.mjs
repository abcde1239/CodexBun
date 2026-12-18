import { execFileSync } from "node:child_process";
import { sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assets, validateRelease, newer } from "../packages/update-protocol/index.ts";
import { readSignedRelease } from "../packages/update-protocol/node.ts";
import { releaseEnvironment } from "./package-environment.mjs";
import { verifyReleaseArchives } from "./release-archives.mjs";
import { collectReleaseAssets, replaceFile } from "./release-checksums.mjs";

const output = fileURLToPath(new URL("../build/", import.meta.url));

export function createRelease({ tag, previous, files, desktop, expo }) {
  if (previous && (tag === previous.windows.tag || tag === previous.android.tag))
    throw Error("A release needs a new tag");
  function artifact(platform, version, extra) {
    const old = previous?.[platform];
    const { sha256, bytes } = files.get(assets[platform]);
    if (old && old.sha256 === sha256) {
      if (
        old.bytes !== bytes ||
        old.version !== version ||
        Object.entries(extra).some(([key, value]) => old[key] !== value)
      )
        throw Error(`Cannot relabel an unchanged ${platform} build`);
      return old;
    }
    if (
      old &&
      (platform === "android" ? extra.versionCode <= old.versionCode : !newer(version, old.version))
    )
      throw Error(`New ${platform} builds need a new version`);
    return { tag, version, sha256, bytes, ...extra };
  }
  const release = validateRelease({
    schemaVersion: 1,
    product: "CodexBun",
    channel: "stable",
    windows: artifact("windows", desktop.version, { arch: "x64" }),
    android: artifact("android", expo.version, {
      package: expo.android.package,
      versionCode: expo.android.versionCode,
    }),
  });
  if (previous && release.windows === previous.windows && release.android === previous.android)
    throw Error("Neither application changed");

  return release;
}

// Check the distributed files, not just the source versions. Neither tool runs the installer.
function verifyWindows(windows) {
  const powershell = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const version = execFileSync(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[Diagnostics.FileVersionInfo]::GetVersionInfo($env:INSTALLER).ProductVersion",
    ],
    {
      env: { ...releaseEnvironment("windows"), INSTALLER: join(output, assets.windows) },
      windowsHide: true,
      encoding: "utf8",
    },
  ).trim();
  if (version !== windows.version) throw Error("Windows installer version mismatch");
}
function verifyAndroid(android) {
  const sdk = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android/Sdk"),
    "D:/DevSetup/Android/Sdk",
  ];
  const aapt = sdk
    .filter(Boolean)
    .map((root) => join(root, "build-tools/37.0.0/aapt.exe"))
    .find(existsSync);
  if (!aapt) throw Error("Set ANDROID_HOME to the Android SDK with Build Tools 37.0.0");
  const info = execFileSync(aapt, ["dump", "badging", join(output, assets.android)], {
    env: releaseEnvironment("android"),
    windowsHide: true,
    encoding: "utf8",
  });
  const apk = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(info);
  if (
    !apk ||
    apk[1] !== android.package ||
    Number(apk[2]) !== android.versionCode ||
    apk[3] !== android.version
  )
    throw Error("Android package or version mismatch");
  const abis = /^native-code: (.+)$/m.exec(info)?.[1].trim().split(/\s+/).sort();
  if (abis?.join(" ") !== "'arm64-v8a' 'x86_64'") throw Error("Expected the dual-ABI release APK");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const checkOnly = args[0] === "--check";
  if (checkOnly) args.shift();
  const [tag, previousFile] = args;
  if (args.length !== 2 || !tag || !previousFile)
    throw Error("Expected [--check] <tag> <previous signed manifest path | --first>");
  const previous =
    previousFile === "--first"
      ? undefined
      : await readSignedRelease(readFileSync(previousFile, "utf8"));
  const desktop = JSON.parse(
    readFileSync(new URL("../apps/desktop/package.json", import.meta.url), "utf8"),
  );
  const { expo } = JSON.parse(
    readFileSync(new URL("../apps/mobile/app.json", import.meta.url), "utf8"),
  );
  const snapshot = await collectReleaseAssets(output);
  const release = createRelease({ tag, previous, files: snapshot.files, desktop, expo });
  await verifyReleaseArchives(output, snapshot.files);
  verifyWindows(release.windows);
  verifyAndroid(release.android);
  await snapshot.assertUnchanged();
  const payload = JSON.stringify(release);
  if (checkOnly) {
    console.log(payload);
  } else {
    const { releaseKey } = await import("./release-key.mjs");
    const envelope =
      JSON.stringify({
        keyId: "codexbun-1",
        payload,
        signature: sign(null, Buffer.from(payload), releaseKey()).toString("base64"),
      }) + "\n";
    await readSignedRelease(envelope);
    await snapshot.writeChecksums();
    await replaceFile(join(output, "signed-update.json"), envelope);
  }
}
