import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertBundledPets, assertPublicAssets } from "../../../../scripts/package-environment.mjs";
import { prunePackages } from "../../../../scripts/prune-packages.mjs";
import { portableHost } from "./portable-host.mjs";
import { stageInstallerNotices } from "./notices.mjs";

const desktop = fileURLToPath(new URL("../../", import.meta.url));
const output = fileURLToPath(new URL("../../../../build/", import.meta.url));
const parts = join(desktop, "build/native/stable-win-x64");
const name = "CodexBun-Windows-x64-Setup";
const compiler = join(process.env.SystemRoot, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
const tar = join(process.env.SystemRoot, "System32/tar.exe");
const iscc =
  [
    process.env.ISCC,
    join(process.env.LOCALAPPDATA, "Programs/Inno Setup 6/ISCC.exe"),
    join(process.env["ProgramFiles(x86)"], "Inno Setup 6/ISCC.exe"),
  ].find((file) => file && existsSync(file)) ?? "ISCC.exe";
mkdirSync(output, { recursive: true });
const temp = mkdtempSync(join(output, ".windows-setup-"));
try {
  execFileSync(tar, ["-xf", join(parts, "CodexBun-Setup.tar.zst"), "-C", temp], {
    stdio: "inherit",
  });
  assertPublicAssets(join(temp, "CodexBun"));
  assertBundledPets(join(temp, "CodexBun/Resources/app/pets"));
  const host = join(temp, "CodexBun/Resources/app/bun/index.js");
  writeFileSync(
    host,
    portableHost(readFileSync(host, "utf8"), [join(desktop, "../.."), process.env.USERPROFILE]),
  );
  stageInstallerNotices(join(temp, "CodexBun"));
  const chromeIntegrationFiles = {
    "chromium-extension": [
      "manifest.json",
      "worker.mjs",
      "document.mjs",
      "popup.html",
      "popup.css",
      "popup.mjs",
      "_locales/zh_CN/messages.json",
      "_locales/en/messages.json",
      "icons/16.png",
      "icons/24.png",
      "icons/32.png",
      "icons/48.png",
      "icons/128.png",
    ],
    "chromium-native": [
      "install-host.ps1",
      "launcher.cmd",
      "bridge.mjs",
      "relay.mjs",
      "windows-pipe.mjs",
    ],
  };
  for (const [folder, names] of Object.entries(chromeIntegrationFiles)) {
    for (const file of names) {
      if (!existsSync(join(temp, "CodexBun/Resources/app", folder, file)))
        throw new Error(`The packaged Chrome integration is missing ${folder}/${file}.`);
    }
  }
  const trayIcon = readFileSync(join(temp, "CodexBun/Resources/app/views/mainview/app.ico"));
  if (
    trayIcon.readUInt32LE(0) !== 0x00010000 ||
    !trayIcon.equals(readFileSync(join(desktop, "public/app.ico")))
  )
    throw new Error("The packaged Windows tray icon does not match the application icon.");
  const { version } = JSON.parse(
    readFileSync(join(temp, "CodexBun/Resources/version.json"), "utf8"),
  );
  execFileSync(
    compiler,
    [
      "/nologo",
      "/target:winexe",
      "/platform:x64",
      "/codepage:65001",
      "/optimize+",
      "/reference:System.Windows.Forms.dll",
      `/out:${join(temp, "CheckEngine.exe")}`,
      fileURLToPath(new URL("./Setup.cs", import.meta.url)),
    ],
    { stdio: "inherit" },
  );
  execFileSync(
    iscc,
    [
      "/Q",
      `/DStage=${temp}`,
      `/DAppVersion=${version}`,
      `/DProductIcon=${join(desktop, "public/app.ico")}`,
      fileURLToPath(new URL("./setup.iss", import.meta.url)),
    ],
    { input: "\n", windowsHide: true },
  );
  execFileSync(tar, ["-acf", name + ".zip", name + ".exe"], {
    cwd: temp,
    stdio: "inherit",
  });
  for (const extension of [".exe", ".zip"]) {
    renameSync(join(temp, name + extension), join(output, name + extension));
  }
  prunePackages(output, "windows");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
