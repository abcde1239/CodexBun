import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { promisify } from "node:util";
import type { CliDiagnostic } from "../../../shared/app/cliDiagnostic.ts";
import { engineEnvironment } from "./engineEnvironment.ts";
import { CodexCliNotFoundError, resolveCodexCommand } from "./launchCommand.ts";

export async function diagnoseCodexCli(binary?: string): Promise<CliDiagnostic> {
  const source = binary ? "CODEXBUN_CODEX_BINARY" : "PATH";
  let path: string | undefined;
  try {
    const command = resolveCodexCommand(binary);
    path = command.prefix[0] ?? command.file;
    const { stdout } = await promisify(execFile)(command.file, [...command.prefix, "--version"], {
      cwd: homedir(),
      env: engineEnvironment(false),
      windowsHide: true,
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 8192,
    });
    const version = /^codex-cli\s+(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/u.exec(stdout.trim())?.[1];
    if (!version)
      return {
        status: "unavailable",
        source,
        path,
        detail: "程序未返回可识别的 Codex CLI 版本，请核对可执行文件。",
      };
    return { status: "ready", source, path, version };
  } catch (error) {
    if (error instanceof CodexCliNotFoundError) {
      return {
        status: "unavailable",
        source,
        missingInstallation: true,
        detail: "在 PATH 中找不到 Codex CLI。已安装时，请检查 PATH 并重启 CodexBun。",
      };
    }
    const detail = path
      ? "无法运行 Codex CLI 的版本检查。请核对文件、执行权限及启动器依赖。"
      : binary
        ? "请将 CODEXBUN_CODEX_BINARY 设置为 Codex 可执行文件的绝对路径。"
        : error instanceof Error && error.message.includes("node.exe")
          ? "已找到 npm 启动器，请将 Node.js 加入 PATH。"
          : "无法检查 PATH 中的 Codex CLI。请检查启动目录的访问权限。";
    return { status: "unavailable", source, path, detail };
  }
}
