import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";

// Follows the official CLI's Windows desktop handoff: verify the Store package
// before opening a fixed codex: URI. No renderer-supplied URL or script is used.
const launchScript = `
$ErrorActionPreference = 'Stop'
if (-not (Get-AppxPackage -Name OpenAI.Codex | Where-Object {
  $_.PublisherId -in @('2p2nqsd0c76g0', '3k8sg7r9htsxt')
} | Select-Object -First 1)) { exit 2 }
Start-Process -FilePath $env:CODEXBUN_HANDOFF_URI
`;

export async function launchOfficialCodexThread(threadId: string) {
  if (!isCodexThreadId(threadId) || process.platform !== "win32")
    throw new Error("此会话不支持在 Codex 中继续。");
  const shell = join(
    process.env.SystemRoot || "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  try {
    await promisify(execFile)(shell, ["-NoProfile", "-NonInteractive", "-Command", launchScript], {
      env: { ...process.env, CODEXBUN_HANDOFF_URI: `codex://threads/${threadId}` },
      timeout: 8_000,
      windowsHide: true,
    });
  } catch (cause) {
    if ((cause as { code?: unknown })?.code === 2)
      throw new Error("未找到官方 Codex 桌面端。可以复制会话 ID 后手动继续。");
    throw new Error("无法将会话交给官方 Codex。可以复制会话 ID 后手动继续。");
  }
}
