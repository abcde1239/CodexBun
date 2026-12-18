import { execFile } from "node:child_process";
import { win32 } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const probe = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$label = $env:CODEXBUN_START_APP_NAME
$pattern = [System.Management.Automation.WildcardPattern]::Escape($label)
$entries = @(Get-StartApps -Name $pattern | Where-Object { $_.Name -eq $label } | Select-Object -ExpandProperty AppID -Unique)
if ($entries.Count -eq 0) { '{"status":"not_found"}'; return }
if ($entries.Count -gt 1) { '{"status":"ambiguous"}'; return }
if ($entries[0] -notmatch '^([a-z0-9.-]+)_([a-z0-9]{13})!([a-z0-9_.-]+)$') { '{"status":"unavailable"}'; return }
$aumid = $entries[0]
$packageName, $publisher, $app = $Matches[1], $Matches[2], $Matches[3]
$family = $packageName + '_' + $publisher
$packages = @(Get-AppxPackage -Name $packageName -PackageTypeFilter Main | Where-Object {
  $_.PackageFamilyName -eq $family -and $_.Status -eq 'Ok'
})
if ($packages.Count -ne 1) { '{"status":"unavailable"}'; return }
$manifest = Get-AppxPackageManifest -Package $packages[0]
$apps = @($manifest.Package.Applications.Application | Where-Object { $_.Id -eq $app })
if ($apps.Count -ne 1 -or !$apps[0].Executable) { '{"status":"unavailable"}'; return }
@{ status = "found"; aumid = $aumid; executable = [IO.Path]::GetFileName($apps[0].Executable) } | ConvertTo-Json -Compress
`;

// The immutable probe is compiled once per host module. Its input and the live
// registration result stay per call so independent launch checks stay fresh.
const encodedProbe = Buffer.from(probe, "utf16le").toString("base64");

type LocalizedAppLookup =
  | { status: "found"; aumid: string; executable: string }
  | { status: "ambiguous" }
  | { status: "not_found" }
  | { status: "unavailable" };

/** Only an explicit negative lookup allows the caller to try a partial name. */
export async function findLocalizedNativeApp(
  label: string,
  signal: AbortSignal,
): Promise<LocalizedAppLookup> {
  signal.throwIfAborted();
  const system = process.env.SystemRoot;
  if (process.platform !== "win32" || !system || !/^[a-z]:\\/i.test(system))
    return { status: "unavailable" };
  const shell = win32.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const { stdout } = await exec(
      shell,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodedProbe],
      {
        cwd: win32.dirname(shell),
        windowsHide: true,
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        maxBuffer: 4096,
        env: { SystemRoot: system, WINDIR: system, CODEXBUN_START_APP_NAME: label },
      },
    );
    const result = JSON.parse(stdout) as Record<string, unknown>;
    if (result.status === "ambiguous" || result.status === "not_found")
      return { status: result.status };
    if (
      result.status === "found" &&
      typeof result.aumid === "string" &&
      /^[a-z0-9.-]+_[a-z0-9]{13}![a-z0-9_.-]+$/i.test(result.aumid) &&
      typeof result.executable === "string" &&
      /^[^\\/:*?"<>|\p{C}]+\.exe$/iu.test(result.executable)
    )
      return { status: "found", aumid: result.aumid, executable: result.executable };
  } catch {
    signal.throwIfAborted();
  }
  return { status: "unavailable" };
}
