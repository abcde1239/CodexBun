import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { win32 } from "node:path";
import { promisify } from "node:util";
import { findCloudflared } from "../../../../../mobile-server/src/connectivity/cloudflared.ts";
import type {
  InstallerComponentAction,
  InstallerComponentOutcome,
  InstallerComponentRow,
  InstallerInventoryOptions,
} from "../../platform/windows/installerInventoryTypes.ts";

const exec = promisify(execFile);
const id = "Cloudflare.cloudflared";
const vendor = "https://github.com/cloudflare/cloudflared/releases/download/";
const latestUrl = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest";
const assetName = "cloudflared-windows-amd64.msi";
// Upgrade and executable component identifiers from Cloudflare's cloudflared.wxs.
const upgradeCode = "{23F90FDD-9328-47EA-AB52-5380855A4B12}";
const componentCode = "{35E5E858-9372-4449-BF73-1CD6F7267128}";
const exactPackage = ["--id", id, "--exact", "--source", "winget"];
const machineMsi = ["--scope", "machine", "--architecture", "x64"];
const noPrompts = ["--disable-interactivity", "--accept-source-agreements"];
const stableVersion = /^[1-9]\d{3}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d{0,3})$/;
const maximumReleaseBytes = 256 * 1024;

type Managed = { path: string; version: string };
type Local = { row: InstallerComponentRow; managed?: Managed; canInstall?: true };
type Release = { version: string; url: string; sha256: string };

function version(value: unknown): value is string {
  return typeof value === "string" && stableVersion.test(value);
}

function compare(a: string, b: string) {
  const [yearA, monthA, patchA] = a.split(".").map(Number);
  const [yearB, monthB, patchB] = b.split(".").map(Number);
  return yearA - yearB || monthA - monthB || patchA - patchB;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function samePath(a: string, b: string) {
  return win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase();
}

function officialDestinations() {
  return [process.env.ProgramW6432, process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]
    .filter((directory): directory is string => !!directory && /^[a-z]:[\\/]/i.test(directory))
    .map((directory) => win32.join(directory, "cloudflared", "cloudflared.exe"));
}

function windowsWinget() {
  const local = process.env.LOCALAPPDATA;
  return local && /^[a-z]:[\\/]/i.test(local)
    ? win32.join(local, "Microsoft", "WindowsApps", "winget.exe")
    : undefined;
}

async function run(file: string, args: string[], signal: AbortSignal, timeout = 4000) {
  // Neither the version probe nor WinGet needs pairing, Cloudflare, or app credentials.
  const allowed =
    /^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|OS|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432)$/i;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => allowed.test(name)),
  );
  const { stdout } = await exec(file, args, {
    signal,
    timeout,
    env,
    windowsHide: true,
    maxBuffer: 256 * 1024,
  });
  return stdout;
}

async function probe(path: string, signal: AbortSignal): Promise<InstallerComponentRow> {
  const actual = await run(path, ["--version"], signal).catch(() => "");
  signal.throwIfAborted();
  const installedVersion = /^cloudflared version (\S+)/m.exec(actual)?.[1];
  if (!version(installedVersion)) return { status: "unknown" };
  const help = await run(path, ["tunnel", "--help"], signal).catch(() => "");
  signal.throwIfAborted();
  if (!help.trim()) return { status: "unknown", installedVersion };
  const status =
    /^\s+--no-autoupdate(?:[\s,]|$)/m.test(help) && /^\s+--url(?:[\s,]|$)/m.test(help)
      ? "compatible"
      : "incompatible";
  return { status, installedVersion };
}

async function registeredMsi(): Promise<Managed | "none" | "unknown"> {
  if (typeof Bun === "undefined") return "unknown";
  // Query Windows Installer registration without running MSI repair or Win32_Product.
  const { dlopen, ptr } = await import("bun:ffi");
  const msi = dlopen("msi.dll", {
    MsiEnumRelatedProductsW: { args: ["ptr", "u32", "u32", "ptr"], returns: "u32" },
    MsiGetComponentPathExW: { args: ["ptr", "ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    MsiGetProductInfoExW: { args: ["ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "u32" },
  });
  const wide = (value: string) => Buffer.from(value + "\0", "utf16le");
  const decode = (value: Buffer) => value.toString("utf16le").split("\0", 1)[0];
  const machineContext = 4;
  const noMoreProducts = 259;
  const product = Buffer.alloc(78);
  try {
    const upgrade = wide(upgradeCode);
    const found = msi.symbols.MsiEnumRelatedProductsW(ptr(upgrade), 0, 0, ptr(product));
    if (found === noMoreProducts) return "none";
    if (
      found !== 0 ||
      msi.symbols.MsiEnumRelatedProductsW(ptr(upgrade), 0, 1, ptr(Buffer.alloc(78))) !==
        noMoreProducts
    )
      return "unknown";
    const component = wide(componentCode);
    const path = Buffer.alloc(4096);
    const pathLength = new Uint32Array([2048]);
    const state = msi.symbols.MsiGetComponentPathExW(
      ptr(product),
      ptr(component),
      null,
      machineContext,
      ptr(path),
      ptr(pathLength),
    );
    const installedPath = decode(path);
    if (
      ![2, 3].includes(state) ||
      !officialDestinations().some((location) => samePath(location, installedPath))
    )
      return "unknown";
    const property = wide("VersionString");
    const value = Buffer.alloc(96);
    const length = new Uint32Array([48]);
    if (
      msi.symbols.MsiGetProductInfoExW(
        ptr(product),
        null,
        machineContext,
        ptr(property),
        ptr(value),
        ptr(length),
      ) !== 0
    )
      return "unknown";
    const registeredVersion = decode(value);
    return version(registeredVersion)
      ? { path: installedPath, version: registeredVersion }
      : "unknown";
  } finally {
    msi.close();
  }
}

async function inspectLocal(signal: AbortSignal): Promise<Local> {
  signal.throwIfAborted();
  const configured = process.env.CLOUDFLARED_PATH;
  const selected = findCloudflared(configured);
  if (configured) return { row: selected ? await probe(selected, signal) : { status: "unknown" } };

  // A portable or PATH copy can be perfectly usable while being outside the MSI's control.
  const row = selected ? await probe(selected, signal) : { status: "missing" as const };
  const destinations = officialDestinations();
  if (!destinations.length || (selected && !destinations.some((path) => samePath(path, selected))))
    return { row: selected ? row : { status: "unknown" } };

  const msi = await registeredMsi().catch(() => "unknown" as const);
  signal.throwIfAborted();
  if (msi === "unknown") return { row: selected ? row : { status: "unknown" } };
  if (msi === "none") {
    if (selected) return { row };
    for (const path of destinations) {
      const occupied = await lstat(path).then(
        () => true,
        (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
      );
      if (occupied) return { row: { status: "unknown" } };
    }
    return { row, canInstall: true };
  }
  if (selected) {
    const canonical = await realpath(selected).catch(() => undefined);
    if (!canonical || !samePath(canonical, msi.path) || !samePath(selected, msi.path))
      return { row };
    if (row.installedVersion && row.installedVersion !== msi.version) return { row };
  } else {
    const present = await lstat(msi.path).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
    );
    if (present) return { row: { status: "unknown" } };
  }
  if (row.status === "unknown") return { row };
  if (row.status !== "compatible")
    return { row: { status: "incompatible", installedVersion: msi.version }, managed: msi };
  return { row, managed: msi };
}

async function readLatest(signal: AbortSignal): Promise<Release | undefined> {
  const response = await fetch(latestUrl, {
    redirect: "error",
    cache: "no-store",
    headers: { Accept: "application/vnd.github+json" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(4500)]),
  });
  const reader = response.body?.getReader();
  if (!reader) return;
  let release: Record<string, unknown>;
  try {
    if (!response.ok) return;
    const buffers: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maximumReleaseBytes) return;
      buffers.push(chunk.value);
    }
    release = record(JSON.parse(Buffer.concat(buffers, length).toString("utf8")));
  } finally {
    await reader.cancel().catch(() => {});
  }
  const tag = release.tag_name;
  if (
    !version(tag) ||
    release.draft !== false ||
    release.prerelease !== false ||
    !Array.isArray(release.assets)
  )
    return;
  const assets = release.assets.map(record).filter((asset) => asset.name === assetName);
  if (assets.length !== 1) return;
  const [asset] = assets;
  const url = vendor + tag + "/" + assetName;
  const digest = asset.digest;
  if (
    asset.state !== "uploaded" ||
    asset.browser_download_url !== url ||
    typeof asset.size !== "number" ||
    !Number.isInteger(asset.size) ||
    asset.size <= 0 ||
    asset.size > 64 * 1024 * 1024 ||
    typeof digest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/i.test(digest)
  )
    return;
  return { version: tag, url, sha256: digest.slice(7).toLowerCase() };
}

function hasToken(text: string, token: string) {
  return text.split(/\s+/).includes(token);
}

async function verifiedLatest(winget: string, signal: AbortSignal, managed?: Managed) {
  const [release, source, installed] = await Promise.all([
    readLatest(signal),
    run(winget, ["source", "list", "--name", "winget", "--disable-interactivity"], signal),
    managed &&
      run(
        winget,
        ["list", ...exactPackage, "--scope", "machine", "--disable-interactivity"],
        signal,
      ),
  ]);
  if (
    !release ||
    !hasToken(source, "Microsoft.PreIndexed.Package") ||
    !hasToken(source, "https://cdn.winget.microsoft.com/cache") ||
    !hasToken(source, "Microsoft.Winget.Source_8wekyb3d8bbwe")
  )
    return;
  if (managed) {
    const rows =
      installed
        ?.split(/\r?\n/)
        .map((line) => line.trim().split(/\s+/))
        .filter((row) => row.includes(id)) ?? [];
    if (rows.length !== 1 || rows[0][rows[0].indexOf(id) + 1] !== managed.version) return;
  }
  const match = await run(
    winget,
    [
      "show",
      ...exactPackage,
      "--version",
      release.version,
      ...machineMsi,
      "--installer-type",
      "wix",
      "--disable-interactivity",
    ],
    signal,
    6500,
  );
  // Labels are localized. WinGet displays the selected installer type, URL and hash consecutively.
  const values = match.split(/\r?\n/).map((line) => line.trim().split(/\s+/).at(-1));
  const installer = values.indexOf(release.url);
  if (
    installer < 1 ||
    values.lastIndexOf(release.url) !== installer ||
    values[installer - 1] !== "wix" ||
    values[installer + 1]?.toLowerCase() !== release.sha256
  )
    return;
  return release.version;
}

function actionable(local: Local, target: string) {
  const installed = local.managed?.version;
  return (
    local.canInstall ||
    (installed &&
      (compare(target, installed) > 0 ||
        (target === installed && local.row.status === "incompatible")))
  );
}

export async function inspectInstallerCloudflared(
  options: InstallerInventoryOptions,
): Promise<InstallerComponentRow> {
  if (process.platform !== "win32") return { status: "unknown" };
  const local = await inspectLocal(options.signal);
  const winget = windowsWinget();
  if (options.offline || process.arch !== "x64" || !winget || (!local.canInstall && !local.managed))
    return local.row;
  const availableVersion = await verifiedLatest(winget, options.signal, local.managed).catch(
    () => undefined,
  );
  options.signal.throwIfAborted();
  return availableVersion && actionable(local, availableVersion)
    ? { ...local.row, availableVersion }
    : local.row;
}

function plan(local: Local, action: InstallerComponentAction, target: string) {
  if (action.action === "install") return local.canInstall ? "install" : undefined;
  const installed = local.managed?.version;
  if (!installed || action.fromVersion !== installed) return;
  if (compare(target, installed) < 0) return;
  if (action.action === "update")
    return local.row.status === "compatible" && compare(target, installed) > 0
      ? "upgrade"
      : undefined;
  if (local.row.status === "incompatible") return target === installed ? "repair" : "upgrade";
}

export async function applyInstallerCloudflared(
  action: InstallerComponentAction,
  options: InstallerInventoryOptions,
): Promise<InstallerComponentOutcome> {
  if (process.platform !== "win32") return "unavailable";
  const { signal } = options;
  const local = await inspectLocal(signal);
  if (action.action === "install" && local.row.status === "compatible") return "existing";
  const winget = windowsWinget();
  if (options.offline || process.arch !== "x64" || !winget || (!local.canInstall && !local.managed))
    return "unavailable";
  if (action.action !== "install") {
    if (!version(action.targetVersion) || !plan(local, action, action.targetVersion))
      return local.row.status === "compatible" && local.managed?.version === action.targetVersion
        ? "existing"
        : "unavailable";
  }
  const target = await verifiedLatest(winget, signal, local.managed).catch(() => undefined);
  signal.throwIfAborted();
  if (!target || (action.action !== "install" && target !== action.targetVersion))
    return "unavailable";

  // Recheck the selected executable and MSI registration after the online lookups.
  const before = await inspectLocal(signal);
  if (action.action === "install" && before.row.status === "compatible") return "existing";
  if (
    before.managed?.version !== local.managed?.version ||
    before.managed?.path !== local.managed?.path
  )
    return "unavailable";
  const mode = plan(before, action, target);
  if (!mode) return "unavailable";
  const args = [
    mode,
    ...exactPackage,
    "--version",
    target,
    ...machineMsi,
    ...(mode === "repair" ? [] : ["--installer-type", "wix"]),
    ...(mode === "install" ? ["--no-upgrade"] : []),
    "--silent",
    "--accept-package-agreements",
    ...noPrompts,
  ];
  // A process result alone is insufficient. The app must resolve the exact compatible MSI.
  await run(winget, args, signal, 120_000).catch(() => {});
  signal.throwIfAborted();
  const after = await inspectLocal(signal);
  if (
    after.row.status !== "compatible" ||
    after.row.installedVersion !== target ||
    after.managed?.version !== target
  )
    return "unavailable";
  return mode === "install" ? "installed" : "updated";
}
