import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { open, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { verifyCliAppServer } from "./cliUpdateProbe.ts";
import { engineEnvironment } from "./engineEnvironment.ts";
import { CodexCliNotFoundError, resolvePathCodexCommand } from "./launchCommand.ts";

const run = promisify(execFile);
const registry = "https://registry.npmjs.org";
const coreVersion = "(?:0|[1-9]\\d{0,8})(?:\\.(?:0|[1-9]\\d{0,8})){2}";
const stable = new RegExp(`^${coreVersion}$`, "u");
const reportedVersion = new RegExp(
  `^codex-cli (${coreVersion})(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
  "u",
);

export function isStableVersion(value: unknown): value is string {
  return typeof value === "string" && stable.test(value);
}

export function compareVersions(left: string, right: string) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
}

export function windowsTarget() {
  if (process.platform === "win32") {
    if (process.arch === "x64") return "x86_64-pc-windows-msvc";
    if (process.arch === "arm64") return "aarch64-pc-windows-msvc";
  }
  throw new Error("CLI 自动更新仅支持 Windows x64 和 arm64。");
}

async function request(url: string, timeout: number) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error(`官方 npm 仓库返回 HTTP ${response.status}。`);
  return response;
}

export async function latestVersion(): Promise<string> {
  windowsTarget();
  const manifest = await (await request(`${registry}/@openai%2fcodex/latest`, 30_000)).json();
  if (
    manifest?.name !== "@openai/codex" ||
    !isStableVersion(manifest.version) ||
    manifest.optionalDependencies?.[`@openai/codex-win32-${process.arch}`] !==
      `npm:@openai/codex@${manifest.version}-win32-${process.arch}`
  ) {
    throw new Error("官方 npm 仓库未提供可验证的 Windows 稳定版本。");
  }
  return manifest.version;
}

async function downloadArchive(version: string, destination: string) {
  const platformVersion = `${version}-win32-${process.arch}`;
  const manifest = await (
    await request(`${registry}/@openai%2fcodex/${platformVersion}`, 30_000)
  ).json();
  const tarball = `${registry}/@openai/codex/-/codex-${platformVersion}.tgz`;
  if (
    manifest?.name !== "@openai/codex" ||
    manifest.version !== platformVersion ||
    manifest.dist?.tarball !== tarball ||
    typeof manifest.dist?.integrity !== "string" ||
    !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(manifest.dist.integrity)
  ) {
    throw new Error("官方平台包的地址或 SHA-512 校验信息无效。");
  }
  const response = await request(tarball, 300_000);
  if (!response.body) throw new Error("未收到官方平台包。");
  const digest = createHash("sha512");
  const file = await open(destination, "wx");
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      digest.update(value);
      await file.writeFile(value);
    }
  } finally {
    await file.close();
    await reader.cancel().catch(() => {});
  }
  if (`sha512-${digest.digest("base64")}` !== manifest.dist.integrity) {
    throw new Error("官方平台包 SHA-512 校验失败。");
  }
}

async function probe(file: string, prefix: string[], home: string) {
  const { stdout } = await run(file, [...prefix, "--version"], {
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 8192,
    cwd: home,
    env: { ...engineEnvironment(false), CODEX_HOME: home },
  });
  return stdout.trim();
}

export async function pathVersion(home: string): Promise<string | null> {
  try {
    const { file, prefix } = resolvePathCodexCommand();
    const version = reportedVersion.exec(await probe(file, prefix, home))?.[1];
    if (!version) throw new Error();
    return version;
  } catch (error) {
    if (error instanceof CodexCliNotFoundError) return null;
    throw new Error("无法确认 PATH 中的 Codex CLI 版本，已保留现有启动方式。");
  }
}

export async function stageRelease(version: string, stage: string, home: string) {
  const target = windowsTarget();
  const archive = join(stage, "release.tgz");
  await downloadArchive(version, archive);
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw new Error("无法定位 Windows 系统解压程序。");
  await run(join(systemRoot, "System32", "tar.exe"), ["-xzf", archive, "-C", stage], {
    cwd: stage,
    env: engineEnvironment(false),
    windowsHide: true,
    timeout: 180_000,
  }).catch(() => {
    throw new Error("无法解压已校验的官方 Windows 平台包。");
  });
  const native = join(stage, "package", "vendor", target);
  const layout = JSON.parse(await readFile(join(native, "codex-package.json"), "utf8"));
  if (
    layout.layoutVersion !== 1 ||
    layout.target !== target ||
    layout.version !== version ||
    layout.entrypoint !== "bin/codex.exe" ||
    layout.resourcesDir !== "codex-resources" ||
    layout.pathDir !== "codex-path"
  )
    throw new Error("不支持此 Windows 平台包的原生目录结构。");
  for (const companion of [
    "codex-resources/codex-command-runner.exe",
    "codex-resources/codex-windows-sandbox-setup.exe",
    "codex-path/rg.exe",
  ]) {
    if (!(await stat(join(native, companion))).isFile())
      throw new Error("Windows 平台包缺少配套文件。");
  }
  if ((await probe(join(native, "bin", "codex.exe"), [], home)) !== `codex-cli ${version}`) {
    throw new Error("Windows 平台包的 CLI 版本验证失败。");
  }
  await verifyCliAppServer(join(native, "bin", "codex.exe"), home);
  return native;
}
