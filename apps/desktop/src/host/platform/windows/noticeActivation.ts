import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";

export const noticeProtocol = "codexbun-notice";
export function noticeActivationId(uri: string): string | null {
  const match =
    /^codexbun-notice:\/\/notice\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(
      uri,
    );
  return match?.[1] ?? null;
}
export function noticeActivationDirectory() {
  if (!process.env.LOCALAPPDATA) throw new Error("Windows 用户目录不可用。");
  return join(process.env.LOCALAPPDATA, "CodexBun", "notice-activation");
}
export function takeNoticeActivation(): string | null {
  const directory = noticeActivationDirectory();
  mkdirSync(directory, { recursive: true });
  let selected: { id: string; at: number } | undefined;
  const receipts = readdirSync(directory).filter((name) => /^[0-9a-f-]{36}\.json$/.test(name));
  for (const name of receipts.slice(0, 100)) {
    const file = join(directory, name);
    const claimed = file + ".claimed-" + process.pid;
    try {
      renameSync(file, claimed);
      const stat = lstatSync(claimed);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024) continue;
      const row = JSON.parse(readFileSync(claimed, "utf8"));
      if (
        typeof row.uri === "string" &&
        Number.isFinite(row.at) &&
        row.at > Date.now() - 86400000 &&
        row.at <= Date.now() + 5000
      ) {
        const id = noticeActivationId(row.uri);
        if (id && (!selected || row.at > selected.at)) selected = { id, at: row.at };
      }
    } catch {
      /* Malformed local activation is ignored. */
    } finally {
      try {
        unlinkSync(claimed);
      } catch {
        /* Another window consumed it. */
      }
    }
  }
  return selected?.id ?? null;
}
const toastScript = `
$ErrorActionPreference='Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime] > $null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml($env:CODEXBUN_TOAST_XML)
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($env:CODEXBUN_TOAST_APP_ID).Show($toast)
`;
const xml = (text: string) =>
  text
    // eslint-disable-next-line no-control-regex -- Strip XML 1.0-invalid code points before LoadXml.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "\uFFFD")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
export function deliverWindowsNotice(
  title: string,
  body: string,
  silent: boolean,
  id: string,
  applicationId = "com.xiaoyou.codexbun.windows",
  alternateSound = false,
) {
  if (!noticeActivationId(`${noticeProtocol}://notice/${id}`)) throw new Error("通知标识无效。");
  const root = process.env.SystemRoot;
  if (!root || !/^[A-Za-z]:\\/.test(root)) throw new Error("Windows 系统目录不可用。");
  const document = `<toast activationType="protocol" launch="${noticeProtocol}://notice/${id}"><visual><binding template="ToastGeneric"><text>${xml(title)}</text><text>${xml(body)}</text></binding></visual>${silent ? '<audio silent="true"/>' : alternateSound ? '<audio src="ms-winsoundevent:Notification.IM"/>' : ""}</toast>`;
  return new Promise<void>((resolve, reject) => {
    execFile(
      join(root, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(toastScript, "utf16le").toString("base64"),
      ],
      {
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 4096,
        env: {
          SystemRoot: root,
          WINDIR: root,
          CODEXBUN_TOAST_XML: document,
          CODEXBUN_TOAST_APP_ID: applicationId,
        },
      },
      (error) => (error ? reject(new Error("Windows 通知投递失败。")) : resolve()),
    );
  });
}
