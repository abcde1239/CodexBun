import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChromiumBridgeRegistration } from "@shared/computer/chromiumBridge.ts";
type Operation = "Status" | "Enable" | "Disable";
const states = new Set(["missing", "registered", "repair", "disabled", "conflict"]);
export function resolveChromiumBridgePaths(moduleUrl: string, executable: string) {
  // Electrobun bundles the host into JavaScript. Only the real source module
  // can use its adjacent repository assets; never discover them through cwd.
  if (
    moduleUrl.startsWith("file:") &&
    moduleUrl.endsWith("/src/host/platform/windows/chromiumBridge.ts")
  ) {
    return {
      script: fileURLToPath(new URL("../../../../native/chromium/install-host.ps1", moduleUrl)),
      extensionDirectory: fileURLToPath(new URL("../../../../../chromium-extension", moduleUrl)),
      sourceBun: executable,
    };
  }
  const root = resolve(dirname(executable), "../Resources/app");
  return {
    script: join(root, "chromium-native/install-host.ps1"),
    extensionDirectory: join(root, "chromium-extension"),
  };
}

const paths = resolveChromiumBridgePaths(import.meta.url, process.execPath);

async function bundled() {
  return (await lstat(paths.script).catch(() => undefined))?.isFile() === true;
}

async function run(operation: Operation): Promise<ChromiumBridgeRegistration> {
  const system = process.env.SystemRoot;
  if (!system || !/^[A-Za-z]:\\/.test(system) || resolve(system) !== system)
    throw Error("Windows 系统目录不可用。");
  const sourceEnableArgs: string[] = [];
  if (operation === "Enable" && paths.sourceBun) {
    const bun = await realpath(paths.sourceBun);
    if (basename(bun).toLowerCase() !== "bun.exe") throw Error("源码桥接需要通过 Bun 启用。");
    sourceEnableArgs.push("-BunPath", bun);
  }
  return new Promise((done, reject) =>
    execFile(
      join(system, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        paths.script,
        "-Action",
        operation,
        ...sourceEnableArgs,
      ],
      {
        env: { SystemRoot: system, WINDIR: system },
        windowsHide: true,
        timeout: 12_000,
        maxBuffer: 4096,
      },
      (error, stdout) => {
        if (error || !states.has(stdout)) reject(Error("无法管理 Chrome 桥接，请重试。"));
        else done(stdout as ChromiumBridgeRegistration);
      },
    ),
  );
}

async function openExtensionDirectory() {
  const { Utils } = await import("electrobun/main");
  const directory = paths.extensionDirectory;
  if (!(await lstat(join(directory, "manifest.json")))?.isFile() || !Utils.openPath(directory))
    throw Error("无法打开 Chrome 扩展目录。");
}

export const chromiumRegistration = {
  windows: process.platform === "win32",
  bundled,
  run,
  openExtensionDirectory,
};
