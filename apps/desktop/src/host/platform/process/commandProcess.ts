import { spawn } from "node:child_process";
import { delimiter, extname, isAbsolute, join, relative, sep } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { releaseProcessIo, watchProcessClose, type ProcessTermination } from "./processStop.ts";
import { commandEnvironment } from "./commandEnvironment.ts";

export { commandEnvironment } from "./commandEnvironment.ts";

type CommandStopReason = "cancelled" | "timed-out";

export const commandOutputLimit = 524288;

export async function installedCommand(root: string, name: string) {
  const names = process.platform === "win32" ? [name + ".exe"] : [name];
  for (const path of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(path.replace(/^"|"$/g, ""))) continue;
    for (const entry of names)
      try {
        const file = await realpath(join(path.replace(/^"|"$/g, ""), entry));
        const rel = relative(root, file);
        if ((rel.startsWith(`..${sep}`) || isAbsolute(rel)) && (await stat(file)).isFile())
          return file;
      } catch {
        /* Try next installed command. */
      }
  }
  throw new Error(`未找到已安装的 ${name}，请先安装并加入 PATH。`);
}

const associatedTextExtensions = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".log",
  ".json",
  ".csv",
  ".tsv",
  ".ini",
  ".toml",
  ".yaml",
  ".yml",
]);

export async function openProjectFileInDefaultApp(path: string, assertCurrent: () => void) {
  if (!associatedTextExtensions.has(extname(path).toLowerCase()))
    throw new Error("系统默认应用仅支持常见文本文件。请在项目环境中选择编辑器打开此文件。");
  const { Utils } = await import("electrobun/main");
  assertCurrent();
  if (!Utils.openPath(path))
    throw new Error("无法用系统默认应用打开文件，请检查 Windows 的默认应用设置。");
}

export async function launchProjectEditor(
  root: string,
  path: string,
  name: "code" | "notepad",
  assertCurrent: () => void,
) {
  const candidates =
    name === "code"
      ? [
          process.env.LOCALAPPDATA &&
            join(process.env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe"),
          process.env.ProgramFiles &&
            join(process.env.ProgramFiles, "Microsoft VS Code", "Code.exe"),
        ]
      : [];
  let executable: string | undefined;
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const resolved = await realpath(candidate);
      const rel = relative(root, resolved);
      if ((await stat(resolved)).isFile() && (rel.startsWith(`..${sep}`) || isAbsolute(rel))) {
        executable = resolved;
        break;
      }
    } catch {
      /* Try another installed location. */
    }
  }
  executable ??= await installedCommand(root, name);
  assertCurrent();
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable!, [path], {
      cwd: root,
      shell: false,
      detached: true,
      stdio: "ignore",
      env: commandEnvironment(),
    });
    child.once("error", () => reject(new Error("无法打开已配置的编辑器。")));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
export async function runCommand(
  file: string,
  args: string[],
  options: {
    cwd: string;
    signal: AbortSignal;
    env?: NodeJS.ProcessEnv;
    input?: string;
    output?: (text: string) => void;
    timeoutMs?: number;
  },
): Promise<{
  output: string;
  stdout: string;
  exitCode: number | null;
  truncated: boolean;
  stop?: { reason: CommandStopReason; termination: ProcessTermination };
}> {
  options.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? commandEnvironment(),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lifecycle = watchProcessClose(child);
    let text = "",
      stdout = "",
      truncated = false;
    let reason: CommandStopReason | undefined;
    const receive = (chunk: string) => {
      if (reason) return;
      const remaining = commandOutputLimit - text.length;
      if (remaining > 0) {
        const part = chunk.slice(0, remaining);
        text += part;
        options.output?.(part);
      }
      if (chunk.length > remaining) truncated = true;
    };
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (reason) return;
      if (stdout.length < commandOutputLimit)
        stdout += chunk.slice(0, commandOutputLimit - stdout.length);
      receive(chunk);
    });
    child.stderr.setEncoding("utf8").on("data", receive);
    const stop = (next: CommandStopReason) => {
      if (reason) return;
      reason = next;
      cleanup();
      void lifecycle.stop().then((termination) => {
        if (termination === "unconfirmed") {
          child.stdout.removeAllListeners("data");
          child.stderr.removeAllListeners("data");
          releaseProcessIo(child);
        }
        const note = next === "timed-out" ? "操作超时" : "操作已取消";
        const status = termination === "unconfirmed" ? "；未确认进程已退出" : "";
        resolve({
          output: `${text}\n${note}${status}；请核对结果后重试。`,
          stdout,
          exitCode: null,
          truncated,
          stop: { reason: next, termination },
        });
      });
    };
    const abort = () => stop("cancelled");
    const timer = setTimeout(() => stop("timed-out"), options.timeoutMs ?? 120000);
    const cleanup = () => {
      clearTimeout(timer);
      options.signal.removeEventListener("abort", abort);
    };
    child.stdin.on("error", () => {});
    child.once("error", (error) => {
      if (reason) return;
      cleanup();
      reject(error);
    });
    void lifecycle.closed.then((exitCode) => {
      if (reason) return;
      cleanup();
      resolve({ output: text, stdout, exitCode, truncated });
    });
    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) abort();
    else child.stdin.end(options.input);
  });
}
