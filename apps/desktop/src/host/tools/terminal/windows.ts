import { win32 } from "node:path";
import type { ProjectPty, TerminalDimensions, TerminalOutput } from "./project.ts";

const INPUT_QUEUE_LIMIT = 262_144;
const EXIT_QUIET_MS = 350;
const EXIT_DRAIN_LIMIT_MS = 2_000;
// Windows PowerShell 5.1 can fail to resolve a bracketed working directory.
// Use the fixed built-in against the OS process cwd. No project text enters the command.
const initializeLocation = Buffer.from(
  "Microsoft.PowerShell.Management\\Set-Location -LiteralPath ([Environment]::CurrentDirectory)",
  "utf16le",
).toString("base64");

function shellEnvironment() {
  // Give the interactive shell ordinary Windows paths, not engine tokens, app state or bridge credentials.
  const allowed =
    /^(?:ALLUSERSPROFILE|APPDATA|COMPUTERNAME|COMSPEC|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|NUMBER_OF_PROCESSORS|OS|PATH|PATHEXT|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|PUBLIC|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key))),
    TERM: "xterm-256color",
  };
}

export function startWindowsPty(
  file: string,
  cwd: string,
  size: TerminalDimensions,
  output: TerminalOutput,
  shellArgs?: string[],
): ProjectPty {
  if (typeof Bun === "undefined" || typeof Bun.Terminal !== "function")
    throw new Error("当前桌面运行时不支持内嵌终端。");
  let pendingBytes = 0;
  let processExited = false;
  let ended = false;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  function finishOutput() {
    if (ended) return;
    ended = true;
    clearTimeout(quiet);
    clearTimeout(deadline);
    output.end();
    if (processExited) terminal.close();
  }
  function armQuietTimer() {
    clearTimeout(quiet);
    quiet = setTimeout(finishOutput, EXIT_QUIET_MS);
  }
  const terminal = new Bun.Terminal({
    ...size,
    data(_terminal, bytes) {
      if (ended) return;
      output.data(bytes);
      if (processExited) armQuietTimer();
    },
    exit() {
      finishOutput();
    },
    drain() {
      pendingBytes = 0;
    },
  });
  let child;
  try {
    const args =
      shellArgs ??
      (win32.basename(file).toLowerCase() === "powershell.exe"
        ? ["-NoLogo", "-NoProfile", "-NoExit", "-EncodedCommand", initializeLocation]
        : ["-NoProfile"]);
    child = Bun.spawn([file, ...args], {
      cwd,
      env: shellEnvironment(),
      terminal,
    });
  } catch (error) {
    terminal.close();
    throw error;
  }
  function processFinished() {
    processExited = true;
    if (ended) {
      terminal.close();
      return;
    }
    // ConPTY can keep its output pipe open after the last process exits. Prefer
    // EOF, but preserve in-flight tail bytes and bound retained handles if it never arrives.
    deadline = setTimeout(finishOutput, EXIT_DRAIN_LIMIT_MS);
    armQuietTimer();
  }
  const exited = child.exited;
  void exited.then(processFinished, processFinished);
  return {
    exited,
    write(data) {
      const bytes = Buffer.byteLength(data);
      if (pendingBytes + bytes > INPUT_QUEUE_LIMIT)
        throw new Error("终端输入队列已满，请稍后重试。");
      pendingBytes += bytes;
      try {
        terminal.write(data);
      } catch (error) {
        pendingBytes = Math.max(0, pendingBytes - bytes);
        throw error;
      }
    },
    resize(cols, rows) {
      terminal.resize(cols, rows);
    },
    async stop() {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill();
      } finally {
        finishOutput();
        terminal.close();
      }
      await exited.catch(() => {});
    },
  };
}
