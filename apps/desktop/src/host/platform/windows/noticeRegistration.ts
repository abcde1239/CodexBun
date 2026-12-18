import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const registration = `
$ErrorActionPreference='Stop'
$base=[Microsoft.Win32.Registry]::CurrentUser
$path='Software\\Classes\\codexbun-notice'
$command='"'+$env:CODEXBUN_NOTICE_HELPER+'" "%1"'
$old=$base.OpenSubKey($path+'\\shell\\open\\command')
if($old){try{if($old.GetValue('') -ne $command){throw 'Protocol belongs to another installation'}}finally{$old.Dispose()}}
$key=$base.CreateSubKey($path)
try{$key.SetValue('','URL:CodexBun notification');$key.SetValue('URL Protocol','')}finally{$key.Dispose()}
$key=$base.CreateSubKey($path+'\\shell\\open\\command')
try{$key.SetValue('',$command)}finally{$key.Dispose()}
$key=$base.CreateSubKey('Software\\Classes\\AppUserModelId\\com.xiaoyou.codexbun.windows')
try{$key.SetValue('DisplayName','CodexBun');$key.SetValue('IconUri',$env:CODEXBUN_NOTICE_ICON)}finally{$key.Dispose()}
[Console]::Write('CODEXBUN_NOTICE_REGISTERED')
`;
let registered: Promise<void> | undefined;
export function ensureWindowsNoticeRegistration() {
  return (registered ??= register().catch((error) => {
    registered = undefined;
    throw error;
  }));
}
async function register() {
  const root = resolve(dirname(process.execPath), "..");
  const helper = join(root, "Resources/app/notification-activate.exe");
  if (
    process.platform !== "win32" ||
    (await realpath(helper)) !== helper ||
    !(await lstat(helper)).isFile()
  )
    throw new Error("通知激活程序不可用，请重新构建或安装 CodexBun。");
  const system = process.env.SystemRoot;
  if (!system || !/^[A-Za-z]:\\/.test(system) || resolve(system) !== system)
    throw new Error("Windows 系统目录不可用。");
  await new Promise<void>((done, reject) =>
    execFile(
      join(system, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(registration, "utf16le").toString("base64"),
      ],
      {
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 4096,
        env: {
          SystemRoot: system,
          WINDIR: system,
          CODEXBUN_NOTICE_HELPER: helper,
          CODEXBUN_NOTICE_ICON: join(root, "Resources/app.ico"),
        },
      },
      (error, stdout) =>
        error || stdout !== "CODEXBUN_NOTICE_REGISTERED"
          ? reject(new Error("通知链接已归属于其他安装，或注册失败；请使用应用内通知。"))
          : done(),
    ),
  );
}
