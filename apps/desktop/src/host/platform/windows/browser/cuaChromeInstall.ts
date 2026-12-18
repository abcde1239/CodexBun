import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { win32 } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const missing = () => new Error("未找到受信任的系统 Google Chrome 安装。");

function localAbsolute(path: string | undefined): path is string {
  return typeof path === "string" && /^[a-z]:\\/i.test(path) && win32.resolve(path) === path;
}

function systemChromePaths() {
  return [
    ...new Set(
      [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]
        .filter(localAbsolute)
        .map((root) => win32.join(root, "Google", "Chrome", "Application", "chrome.exe")),
    ),
  ];
}

async function windowsProbe(script: string, settings: NodeJS.ProcessEnv, signal: AbortSignal) {
  const system = process.env.SystemRoot;
  if (process.platform !== "win32" || !localAbsolute(system)) throw missing();
  const shell = win32.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const { stdout } = await exec(
    shell,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(`$ErrorActionPreference = 'Stop'\n${script}`, "utf16le").toString("base64"),
    ],
    {
      cwd: win32.dirname(shell),
      windowsHide: true,
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      maxBuffer: 16_384,
      env: { ...settings, SystemRoot: system, WINDIR: system },
    },
  );
  return stdout.trim();
}

export async function findSystemChrome(signal: AbortSignal) {
  for (const path of systemChromePaths()) {
    signal.throwIfAborted();
    if (
      !(await realpath(path).then(
        (resolved) => resolved.toLowerCase() === path.toLowerCase(),
        () => false,
      ))
    )
      continue;
    if (
      !(await stat(path).then(
        (info) => info.isFile(),
        () => false,
      ))
    )
      continue;
    try {
      const verified = await windowsProbe(
        String.raw`
$sig = Get-AuthenticodeSignature -LiteralPath $env:CODEXBUN_DAILY_CHROME
if ($sig.Status -eq 'Valid' -and $sig.SignerCertificate.GetNameInfo('SimpleName', $false) -eq 'Google LLC') { 'verified' }
`,
        { CODEXBUN_DAILY_CHROME: path },
        signal,
      );
      signal.throwIfAborted();
      if (verified === "verified") return path;
    } catch {
      signal.throwIfAborted();
    }
  }
  throw missing();
}

type ChromeProcessKind = "daily" | "other" | "unknown";

/** Only process classifications leave the OS probe. Chrome flags can contain private data. */
export async function classifyChromeProcesses(pids: number[], signal: AbortSignal) {
  const kinds = new Map<number, ChromeProcessKind>(pids.map((pid) => [pid, "unknown"]));
  const paths = systemChromePaths().map((path) => path.toLowerCase());
  if (!pids.length || !paths.length || process.platform !== "win32" || typeof Bun === "undefined")
    return kinds;
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    QueryFullProcessImageNameW: { args: ["u64", "u32", "ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  try {
    const ntdll = dlopen("ntdll.dll", {
      NtQueryInformationProcess: { args: ["u64", "u32", "ptr", "u32", "ptr"], returns: "i32" },
    });
    try {
      const image = Buffer.alloc(32_768 * 2);
      const capacity = Buffer.alloc(4);
      // On 64-bit Windows the inline UNICODE_STRING has a 16-byte header and
      // a pointer to UTF-16 text in the same caller-supplied buffer.
      const command = Buffer.alloc(16 + 65_536);
      const base = BigInt(ptr(command));
      for (const pid of pids) {
        signal.throwIfAborted();
        if (!Number.isInteger(pid) || pid < 1 || pid > 0xffffffff) continue;
        const processHandle = kernel.symbols.OpenProcess(0x1000, 0, pid);
        if (!processHandle) continue;
        try {
          capacity.writeUInt32LE(image.length / 2);
          if (
            !kernel.symbols.QueryFullProcessImageNameW(processHandle, 0, ptr(image), ptr(capacity))
          )
            continue;
          const count = capacity.readUInt32LE();
          if (!count || count > image.length / 2) continue;
          const path = image.toString("utf16le", 0, count * 2).toLowerCase();
          if (win32.basename(path) !== "chrome.exe") continue;
          // ProcessCommandLineInformation (60) is query-only. Never read a remote
          // pointer: require the returned text to fit this local buffer.
          const status = ntdll.symbols.NtQueryInformationProcess(
            processHandle,
            60,
            ptr(command),
            command.length,
            null,
          );
          if (status !== 0) continue;
          const length = command.readUInt16LE(0);
          const offset = Number(command.readBigUInt64LE(8) - base);
          if (
            !length ||
            length % 2 ||
            offset < 16 ||
            offset % 2 ||
            offset + length > command.length
          )
            continue;
          const line = command.toString("utf16le", offset, offset + length);
          const custom =
            /(?:^|[\s"]+)--(?:user-data-dir|guest|incognito|headless|app(?:-id)?|remote-debugging-port|remote-debugging-pipe)(?:[=\s"]|$)/iu.test(
              line,
            );
          if (custom) kinds.set(pid, "other");
          else if (paths.includes(path)) kinds.set(pid, "daily");
        } finally {
          kernel.symbols.CloseHandle(processHandle);
        }
      }
    } finally {
      ntdll.close();
    }
  } finally {
    kernel.close();
  }
  return kinds;
}
