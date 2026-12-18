import { execFile } from "node:child_process";
import { lstat, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { acquireEnvironmentLock } from "../../storage/fileLease.ts";

const freshName = /^fresh-([a-f0-9]{64})-[A-Za-z0-9]{6}$/;
const markerName = ".codexbun-fresh-profile-v1";
const profileLifetime = 24 * 60 * 60 * 1000;
type ProfileUse = (names: readonly string[]) => Promise<ReadonlySet<string>>;

function samePath(a: string, b: string) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function statIfPresent(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

async function plainDirectory(path: string) {
  return (await lstat(path)).isDirectory() && samePath(await realpath(path), path);
}

async function validRoot(root: string) {
  return (
    isAbsolute(root) &&
    samePath(resolve(root), root) &&
    samePath(basename(root), "ChromeAutomationSessions") &&
    (await plainDirectory(root))
  );
}

function markerContents(name: string, created: number) {
  return `CodexBun disposable Chrome profile\n${name}\n${created}\n`;
}

async function ownedProfile(root: string, profile: string) {
  const name = basename(profile);
  if (!freshName.test(name) || !samePath(dirname(profile), root) || !(await validRoot(root)))
    return;
  if (!(await plainDirectory(profile))) return;
  const marker = join(profile, markerName);
  const stat = await statIfPresent(marker);
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > 256) return;
  const text = await readFile(marker, "utf8");
  const created = Number(text.split("\n")[2]);
  if (!Number.isSafeInteger(created) || created <= 0 || text !== markerContents(name, created))
    return;
  return created;
}

async function containsOnlyPlainEntries(root: string) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!(await plainDirectory(path)) || !(await containsOnlyPlainEntries(path))) return false;
    } else if (!entry.isFile()) {
      return false;
    }
  }
  return true;
}

async function removeProfile(root: string, profile: string, olderThan?: number) {
  const created = await ownedProfile(root, profile);
  if (created === undefined || (olderThan !== undefined && created > olderThan)) return;
  // A Chrome instance may outlive the host and its lease. Keep any profile with
  // a singleton file, even when the process scan did not find its browser.
  if (
    (await statIfPresent(join(profile, "lockfile"))) ||
    !(await containsOnlyPlainEntries(profile))
  )
    return;
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}

export async function createFreshChromeProfile(root: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key) || !(await validRoot(root)))
    throw new Error("无法确认专用 Chrome 临时资料目录。");
  const profile = await mkdtemp(join(root, `fresh-${key}-`));
  await writeFile(join(profile, markerName), markerContents(basename(profile), Date.now()), {
    flag: "wx",
  });
  return { profile, remove: () => removeProfile(root, profile) };
}

export async function acquireFreshChromeLease(root: string, key: string) {
  if (!/^[a-f0-9]{64}$/.test(key) || !(await validRoot(root)))
    throw new Error("无法确认专用 Chrome 会话锁。");
  const lock = join(root, key + ".lock");
  const stat = await statIfPresent(lock);
  if (stat && (!stat.isFile() || stat.nlink !== 1 || !samePath(await realpath(lock), lock)))
    throw new Error("无法确认专用 Chrome 会话锁。");
  return acquireEnvironmentLock(lock);
}

async function runningChromeProfiles(names: readonly string[]): Promise<ReadonlySet<string>> {
  const windows = process.env.SystemRoot;
  if (process.platform !== "win32" || !windows || !/^[A-Za-z]:\\/.test(windows))
    throw new Error("无法核对正在运行的 Chrome 会话。");
  // Query only these candidate names and unknown process identities. Emit only matching basenames.
  const { stdout } = await promisify(execFile)(
    join(windows, "System32/WindowsPowerShell/v1.0/powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'
      $profiles = $env:CODEXBUN_REAP_PROFILE_NAMES -split ','
      $matches = @($profiles | ForEach-Object { "CommandLine LIKE '%" + $_ + "%'" })
      $filter = "Name = 'chrome.exe' AND (CommandLine IS NULL OR " + ($matches -join ' OR ') + ")"
      $browsers = Get-CimInstance -ClassName Win32_Process -Filter $filter -Property CommandLine
      foreach ($browser in $browsers) {
        if ([string]::IsNullOrWhiteSpace($browser.CommandLine)) { throw 'Chrome process identity unavailable' }
        foreach ($profile in $profiles) {
          if ($browser.CommandLine.IndexOf($profile, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
            [Console]::WriteLine($profile)
          }
        }
      }`,
    ],
    {
      env: {
        SystemRoot: windows,
        WINDIR: windows,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        CODEXBUN_REAP_PROFILE_NAMES: names.join(","),
      },
      timeout: 5000,
      maxBuffer: 32 * 1024,
      windowsHide: true,
    },
  );
  const seen = stdout.split(/\r?\n/).filter(Boolean);
  if (seen.some((name) => !names.includes(name))) throw new Error("Chrome 会话核对结果无效。");
  return new Set(seen);
}

// Hold the original session's cross-process lease from before the process scan
// until removal. Each launch uses a new name, so an acquired old lease and a
// complete scan also cover a host crash just before Chrome gains its singleton.
export async function reapFreshChromeProfiles(
  root: string,
  profileUse: ProfileUse = runningChromeProfiles,
  now = Date.now(),
) {
  if (!(await validRoot(root))) return;
  const olderThan = now - profileLifetime;
  const leases = new Map<string, () => Promise<void>>();
  const candidates: string[] = [];
  try {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (candidates.length >= 32) break; // Bound the process query and work per launch.
      const key = entry.isDirectory() && freshName.exec(entry.name)?.[1];
      if (!key) continue;
      const profile = join(root, entry.name);
      const created = await ownedProfile(root, profile).catch(() => undefined);
      if (created === undefined || created > olderThan) continue;
      if (!leases.has(key)) {
        const release = await acquireFreshChromeLease(root, key).catch(() => undefined);
        if (!release) continue;
        leases.set(key, release);
      }
      candidates.push(entry.name);
    }
    if (candidates.length === 0) return;
    const used = await profileUse(candidates).catch(() => undefined);
    if (!used) return;
    for (const name of candidates) {
      if (!used.has(name)) await removeProfile(root, join(root, name), olderThan).catch(() => {});
    }
  } finally {
    await Promise.allSettled([...leases.values()].map((release) => release()));
  }
}

const sweepInterval = 15 * 60 * 1000;
let lastSweep: { root: string; startedAt: number } | undefined;
let sweeping = false;

export function scheduleFreshChromeProfileSweep(root: string) {
  const now = performance.now();
  if (sweeping || (lastSweep?.root === root && now - lastSweep.startedAt < sweepInterval)) return;
  sweeping = true;
  lastSweep = { root, startedAt: now };
  void reapFreshChromeProfiles(root)
    .catch(() => {})
    .finally(() => {
      sweeping = false;
    });
}
