import { lstatSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packages = {
  android: {
    current: ["CodexBun-Android.apk"],
    historical: /^CodexBun-Android-(?:arm64-)?v\d+(?:\.\d+)+(?:-[\w.-]+)?\.apk$/i,
  },
  windows: {
    current: ["CodexBun-Windows-x64-Setup.exe", "CodexBun-Windows-x64-Setup.zip"],
    historical: /^CodexBun-Windows-x64-Setup[-.]v?\d[\w.-]*\.(exe|zip)$/i,
  },
};

export function prunePackages(directory, platform) {
  if (!Object.hasOwn(packages, platform)) throw new Error("Unknown package platform");
  const { current, historical } = packages[platform];
  for (const name of current) {
    const stat = lstatSync(join(directory, name));
    if (!stat.isFile() || !stat.size) throw new Error(`Missing complete package: ${name}`);
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !historical.test(entry.name)) continue;
    try {
      unlinkSync(join(directory, entry.name));
      console.log(`Removed old package: ${entry.name}`);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  prunePackages(fileURLToPath(new URL("../build/", import.meta.url)), process.argv[2]);
}
