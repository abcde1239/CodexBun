import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, realpath, rename } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { Readable } from "node:stream";
import { machine, platform } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { computerStorage } from "../../storage/computerStorage.ts";
import type { ComputerStorageEntry } from "../../../../shared/computer/computerStorage.ts";
import { acquireEnvironmentLock } from "../../storage/fileLease.ts";
import { probeCuaDriver } from "./cuaDriverCapabilities.ts";
import type {
  InstallerComponentAction,
  InstallerComponentOutcome,
  InstallerComponentRow,
  InstallerInventoryOptions,
} from "../installerInventoryTypes.ts";
import {
  asObject,
  baselineVersion,
  compareVersions,
  compatibleVersion,
  executableNames,
  extractRelease,
  findRelease,
  findReleases,
  knownReleases,
  maxFileBytes,
  sdkNames,
  sha256,
  type Arch,
  type FileDigests,
} from "./cuaDriverRelease.ts";

const executable = executableNames[0];
const receiptName = "verified-release.json";
// Bump when the admission contract changes so an earlier probe cannot authorize new calls.
const receiptFormat = 1;
const maxReceiptBytes = 2048;

function checkAbsolute(path: string, label: string) {
  // Windows considers a drive-relative root such as "\\tools" absolute.
  if (!isAbsolute(path) || (sep === "\\" && parse(path).root.length < 3))
    throw new Error(label + " requires a fully qualified absolute directory.");
}

async function checkReparsePoint(path: string, marker = false) {
  if (process.platform !== "win32" || typeof Bun === "undefined") return;
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    GetFileAttributesW: { args: ["ptr"], returns: "u32" },
  });
  try {
    const wide = Buffer.from(path + "\0", "utf16le");
    const attributes = kernel.symbols.GetFileAttributesW(ptr(wide));
    if (attributes === 0xffffffff ? !marker || (await exists(path)) : (attributes & 0x400) !== 0)
      throw new Error("Invalid or reparse-linked cua-driver path: " + path);
  } finally {
    kernel.close();
  }
}

async function checkDirectory(path: string) {
  if (!(await lstat(path)).isDirectory())
    throw new Error("Expected a regular cua-driver directory: " + path);
  await checkReparsePoint(path);
  const canonical = await realpath(path);
  if (
    (sep === "\\" ? canonical.toLowerCase() : canonical) !==
    (sep === "\\" ? resolve(path).toLowerCase() : resolve(path))
  )
    throw new Error("Linked cua-driver directory: " + path);
}

async function checkFile(path: string, limit = maxFileBytes) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size <= 0 || stat.size > limit)
    throw new Error("Invalid cua-driver file: " + path);
  await checkReparsePoint(path);
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function checkMachine(path: string, arch: Arch) {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(64);
    const head = await file.read(header, 0, header.length, 0);
    if (head.bytesRead !== 64 || header.readUInt16LE() !== 0x5a4d)
      throw new Error("Invalid cua-driver PE header: " + path);
    const offset = header.readUInt32LE(0x3c);
    const pe = await file.read(header, 0, 6, offset);
    if (
      offset >= 64 &&
      pe.bytesRead === 6 &&
      header.readUInt32LE() === 0x4550 &&
      header.readUInt16LE(4) === (arch === "arm64" ? 0xaa64 : 0x8664)
    )
      return;
    throw new Error("Unexpected cua-driver executable architecture: " + path);
  } finally {
    await file.close();
  }
}

async function hashFiles(
  dir: string,
  arch: Arch,
  version: string,
  receipt: boolean,
  signal: AbortSignal,
) {
  await checkDirectory(dir);
  const names = await readdir(dir);
  if (
    names.length !== executableNames.length + Number(receipt) ||
    executableNames.some((name) => !names.includes(name)) ||
    (receipt && !names.includes(receiptName))
  )
    throw new Error("Unexpected cua-driver directory contents: " + dir);
  const hashes = {} as FileDigests;
  for (const name of executableNames) {
    const path = join(dir, name);
    await checkFile(path);
    if (version !== baselineVersion) await checkMachine(path, arch);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path, { signal, highWaterMark: 1024 * 1024 }))
      hash.update(chunk);
    hashes[name] = hash.digest("hex");
  }
  signal.throwIfAborted();
  return hashes;
}

function verifyFiles(actual: FileDigests, expected: FileDigests) {
  for (const name of executableNames) {
    if (actual[name] !== expected[name]) throw new Error("cua-driver SHA-256 mismatch: " + name);
  }
}

async function verifyCache(
  dir: string,
  arch: Arch,
  version: string,
  signal: AbortSignal,
  probe = true,
) {
  await checkDirectory(dir);
  const hasReceipt = await exists(join(dir, receiptName));
  const known = knownReleases[version]?.[arch];
  if (hasReceipt && version !== baselineVersion) {
    const path = join(dir, receiptName);
    await checkFile(path, maxReceiptBytes);
    const receipt = asObject(
      JSON.parse(await readFile(path, { encoding: "utf8", signal })) as unknown,
    );
    const files = asObject(receipt.files);
    if (
      receipt.format !== receiptFormat ||
      receipt.version !== version ||
      receipt.arch !== arch ||
      typeof receipt.archive !== "string" ||
      !sha256.test(receipt.archive) ||
      (known && known.archive !== receipt.archive) ||
      Object.keys(files).length !== executableNames.length ||
      executableNames.some((name) => typeof files[name] !== "string" || !sha256.test(files[name]))
    )
      throw new Error("Invalid cua-driver cache receipt: " + dir);
    const actual = await hashFiles(dir, arch, version, true, signal);
    verifyFiles(actual, files as FileDigests);
    if (known) verifyFiles(actual, known.files);
  } else {
    if (!known) throw new Error("Missing verified cua-driver cache receipt: " + dir);
    verifyFiles(await hashFiles(dir, arch, version, false, signal), known.files);
    if (probe && version !== baselineVersion)
      await probeCuaDriver(join(dir, executable), version, signal);
  }
  return join(dir, executable);
}

function cacheName(version: string, arch: Arch) {
  return version + "-windows-" + arch;
}

async function readCache(root: string, arch: Arch, signal: AbortSignal, probe = true) {
  const suffix = "-windows-" + arch;
  const versions = (await readdir(root))
    .filter((name) => name.endsWith(suffix))
    .map((name) => name.slice(0, -suffix.length))
    .filter(compatibleVersion)
    .sort((a, b) => compareVersions(b, a));
  for (const version of versions) {
    try {
      return await verifyCache(join(root, cacheName(version, arch)), arch, version, signal, probe);
    } catch {
      signal.throwIfAborted();
    }
  }
}

type DriverWorkspace = Awaited<
  ReturnType<ReturnType<typeof storageForCuaDriver>["beginTemporary"]>
>;

async function writeDriverStream(file: FileHandle, stream: Readable, signal: AbortSignal) {
  for await (const chunk of stream) {
    signal.throwIfAborted();
    const bytes = Buffer.from(chunk as Uint8Array);
    for (let offset = 0; offset < bytes.length;) {
      const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset);
      if (!bytesWritten) throw new Error("Could not write the driver staging file.");
      offset += bytesWritten;
    }
  }
  signal.throwIfAborted();
}

function extractToWorkspace(
  workspace: DriverWorkspace,
  arch: Arch,
  release: Parameters<typeof extractRelease>[2],
  signal: AbortSignal,
) {
  return extractRelease(workspace.directory, arch, release, signal, (name, stream) =>
    workspace.write(name, release.version, (file) => writeDriverStream(file, stream, signal)),
  );
}

async function importFiles(
  source: string,
  workspace: DriverWorkspace,
  version: string,
  signal: AbortSignal,
) {
  await checkDirectory(source);
  const names = await readdir(source);
  const allowed = new Set<string>([...executableNames, ...sdkNames]);
  if (names.some((name) => !allowed.has(name)))
    throw new Error("Unexpected cua-driver import directory contents: " + source);
  for (const name of names) await checkFile(join(source, name));
  for (const name of executableNames) {
    signal.throwIfAborted();
    await workspace.write(name, version, (file) =>
      writeDriverStream(file, createReadStream(join(source, name), { signal }), signal),
    );
  }
}

async function install(
  root: string,
  version: string,
  arch: Arch,
  archive: string,
  signal: AbortSignal,
  stageFiles: (workspace: DriverWorkspace) => Promise<FileDigests | undefined>,
) {
  const workspace = await storageForCuaDriver(dirname(root)).beginTemporary({
    application: null,
    purpose: "驱动安装暂存",
  });
  const stage = workspace.directory;
  const dir = join(root, cacheName(version, arch));
  try {
    const expected = await stageFiles(workspace);
    const files = await hashFiles(stage, arch, version, false, signal);
    if (expected) verifyFiles(files, expected);
    if (version !== baselineVersion) {
      await probeCuaDriver(join(stage, executable), version, signal);
      verifyFiles(await hashFiles(stage, arch, version, false, signal), files);
      const receipt = JSON.stringify({ format: receiptFormat, arch, version, archive, files });
      await workspace.write(receiptName, version, (file) => file.writeFile(receipt, { signal }));
    }
    signal.throwIfAborted();
    const displaced = join(root, "pending-" + randomUUID() + "-rejected");
    if (await exists(dir)) {
      await checkDirectory(dir);
      await rename(dir, displaced);
      try {
        await rename(stage, dir);
      } catch (error) {
        await rename(displaced, dir);
        throw error;
      }
    } else await rename(stage, dir);
    return join(dir, executable);
  } finally {
    await workspace
      .finish()
      .catch((error) => console.warn("Could not clean the driver installation workspace", error));
  }
}

async function importRelease(root: string, source: string, arch: Arch, signal: AbortSignal) {
  const name = basename(source).replace(/^cua-driver-rs-(.+)-binary$/, "$1");
  const hint = name.replace(/-windows-(?:x86_64|arm64)$/, "");
  if (compatibleVersion(hint) && name !== hint && name !== cacheName(hint, arch))
    throw new Error("The cua-driver import directory names a different architecture.");
  if (compatibleVersion(hint) && !knownReleases[hint]) {
    const asset = await findRelease(hint, arch, signal);
    return install(root, hint, arch, asset.archive, signal, async (workspace) => {
      await importFiles(source, workspace, hint, signal);
      const reference = await storageForCuaDriver(dirname(root)).beginTemporary({
        application: null,
        purpose: "驱动校验暂存",
      });
      try {
        await extractToWorkspace(reference, arch, asset, signal);
        return await hashFiles(reference.directory, arch, hint, false, signal);
      } finally {
        await reference
          .finish()
          .catch((error) => console.warn("Could not clean the driver reference workspace", error));
      }
    });
  }
  const candidates = compatibleVersion(hint)
    ? [hint]
    : Object.keys(knownReleases).sort((a, b) => compareVersions(b, a));
  let failure: unknown;
  for (const version of candidates) {
    const release = knownReleases[version][arch];
    try {
      return await install(root, version, arch, release.archive, signal, async (workspace) => {
        await importFiles(source, workspace, version, signal);
        return release.files;
      });
    } catch (error) {
      signal.throwIfAborted();
      failure = error;
    }
  }
  throw failure;
}

/** Called on explicit enable, or on first use of an already-enabled local setting. */
export async function ensureCuaDriver(userData: string, signal?: AbortSignal): Promise<string> {
  const deadline = AbortSignal.timeout(180_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  stop.throwIfAborted();
  const arch = cuaArchitecture();
  if (!arch) throw new Error("Unsupported cua-driver platform.");
  return prepareCuaDriverRelease(userData, arch, stop);
}

function cuaArchitecture(): Arch | undefined {
  if (platform() !== "win32") return;
  const cpu = machine();
  if (cpu === "aarch64" || cpu === "arm64") return "arm64";
  if (cpu === "x64" || cpu === "x86_64") return "x86_64";
}

async function inspectLocalCua(
  root: string,
  arch: Arch,
  signal: AbortSignal,
  probe = true,
): Promise<InstallerComponentRow> {
  if (!(await exists(root))) return { status: "missing" };
  await checkDirectory(root);
  const cached = await readCache(root, arch, signal, probe);
  const suffix = "-windows-" + arch;
  if (cached)
    return {
      status: "compatible",
      installedVersion: basename(dirname(cached)).slice(0, -suffix.length),
    };
  const entries = (await readdir(root)).filter((name) => name.endsWith(suffix));
  if (!entries.length) return { status: "missing" };
  const version = entries.length === 1 ? entries[0].slice(0, -suffix.length) : undefined;
  if (version && compatibleVersion(version) && knownReleases[version]?.[arch]) {
    const entry = join(root, entries[0]);
    await checkDirectory(entry);
    return { status: "incompatible", installedVersion: version };
  }
  return { status: "unknown" };
}

// Local inventory only: the shipped hashes define the upgrade ceiling, not a remote tag.
export async function localCuaUpdate(userData: string, signal: AbortSignal) {
  const arch = cuaArchitecture();
  if (!arch || process.env.CODEXBUN_CUA_DRIVER_DIR !== undefined) return;
  const row = await inspectLocalCua(join(userData, "cua-driver"), arch, signal, false);
  if (row.status !== "compatible" || !row.installedVersion) return;
  const installed = row.installedVersion;
  const target = Object.keys(knownReleases)
    .filter(
      (version) =>
        knownReleases[version][arch] &&
        compatibleVersion(version) &&
        compareVersions(version, installed) > 0,
    )
    .sort((a, b) => compareVersions(b, a))[0];
  return { installed, target };
}

// Only releases already admitted by the application are advertised as compatible.
async function latestCuaUpdate(arch: Arch, installed: string, signal: AbortSignal) {
  const versions = Object.keys(knownReleases)
    .filter(compatibleVersion)
    .filter((version) => compareVersions(version, installed) > 0)
    .sort((a, b) => compareVersions(b, a));
  for (const version of versions) {
    const release = await findRelease(version, arch, signal).catch(() => undefined);
    if (release) return release.version;
    signal.throwIfAborted();
  }
}

export async function inspectInstallerCuaDriver(
  options: InstallerInventoryOptions,
): Promise<InstallerComponentRow> {
  const { userData, offline, signal } = options;
  const arch = cuaArchitecture();
  if (!arch) return { status: "unknown" };
  checkAbsolute(userData, "userData");
  const row = await inspectLocalCua(join(userData, "cua-driver"), arch, signal);
  if (process.env.CODEXBUN_CUA_DRIVER_DIR !== undefined)
    return row.status === "compatible" ? row : { status: "unknown" };
  if (!offline && row.status === "compatible" && row.installedVersion) {
    const availableVersion = await latestCuaUpdate(
      arch,
      row.installedVersion,
      AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    ).catch(() => undefined);
    if (availableVersion) return { ...row, availableVersion };
  }
  if (
    !offline &&
    row.status === "incompatible" &&
    row.installedVersion &&
    compatibleVersion(row.installedVersion) &&
    knownReleases[row.installedVersion]?.[arch]
  ) {
    const release = await findRelease(
      row.installedVersion,
      arch,
      AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    ).catch(() => undefined);
    if (release) return { ...row, availableVersion: release.version };
  }
  return row;
}

export async function applyInstallerCuaDriver(
  action: InstallerComponentAction,
  { userData, signal, offline }: InstallerInventoryOptions,
): Promise<InstallerComponentOutcome> {
  const arch = cuaArchitecture();
  if (!arch) return "unavailable";
  const stop = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  const source = process.env.CODEXBUN_CUA_DRIVER_DIR;
  return withCuaCache(userData, arch, stop, async (root) => {
    const current = await inspectLocalCua(root, arch, stop);
    if (action.action === "install") {
      if (current.status === "compatible") return "existing";
      if (current.status !== "missing" || source !== undefined || offline) return "unavailable";
      await downloadCuaDriver(root, arch, stop);
      return "installed";
    }
    const target = action.targetVersion;
    if (
      source !== undefined ||
      offline ||
      !compatibleVersion(target) ||
      !knownReleases[target]?.[arch]
    )
      return "unavailable";
    if (action.action === "update") {
      if (current.status !== "compatible" || !current.installedVersion) return "unavailable";
      if (compareVersions(current.installedVersion, target) >= 0) return "existing";
      if (current.installedVersion !== action.fromVersion) return "unavailable";
    } else {
      if (current.status === "compatible") return "existing";
      if (
        current.status !== "incompatible" ||
        !current.installedVersion ||
        current.installedVersion !== action.fromVersion ||
        current.installedVersion !== target
      )
        return "unavailable";
    }
    const release = await findRelease(
      target,
      arch,
      AbortSignal.any([stop, AbortSignal.timeout(6000)]),
    );
    await install(root, target, arch, release.archive, stop, async (workspace) => {
      await extractToWorkspace(workspace, arch, release, stop);
      return knownReleases[target][arch].files;
    });
    return action.action === "update" ? "updated" : "installed";
  });
}

async function prepareCuaDriverRelease(userData: string, arch: Arch, stop: AbortSignal) {
  const source = process.env.CODEXBUN_CUA_DRIVER_DIR;
  if (source !== undefined) checkAbsolute(source, "CODEXBUN_CUA_DRIVER_DIR");
  return withCuaCache(userData, arch, stop, async (root) => {
    const cached = await readCache(root, arch, stop);
    if (cached) return cached;
    if (source !== undefined) return importRelease(root, resolve(source), arch, stop);
    return downloadCuaDriver(root, arch, stop);
  });
}

async function withCuaCache<T>(
  userData: string,
  arch: Arch,
  stop: AbortSignal,
  apply: (root: string) => Promise<T>,
) {
  checkAbsolute(userData, "userData");
  await mkdir(userData, { recursive: true });
  const root = join(await realpath(userData), "cua-driver");
  await mkdir(root, { recursive: true });
  await checkDirectory(root);
  const lease = join(root, arch + ".lock");
  let retriedWithoutMarker = false;
  for (;;) {
    stop.throwIfAborted();
    let unlock;
    const marker = await lstat(lease).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (marker) {
      if (!marker.isFile() || marker.nlink !== 1) throw new Error("Invalid cua-driver cache lock.");
      await checkReparsePoint(lease, true);
    }
    try {
      unlock = await acquireEnvironmentLock(lease);
    } catch (error) {
      // The Windows owner can release its delete-on-close marker between a failing
      // exclusive open and our check. Retry once even if it has already disappeared.
      const disappeared = !(await exists(lease));
      if (disappeared && retriedWithoutMarker) throw error;
      retriedWithoutMarker = disappeared;
      await delay(150, undefined, { signal: stop });
      continue;
    }
    try {
      return await apply(root);
    } finally {
      await unlock();
    }
  }
}

async function downloadCuaDriver(root: string, arch: Arch, stop: AbortSignal) {
  const lookup = AbortSignal.any([stop, AbortSignal.timeout(110_000)]);
  let candidates: Awaited<ReturnType<typeof findReleases>> = [];
  try {
    candidates = await findReleases(arch, AbortSignal.any([lookup, AbortSignal.timeout(15_000)]));
  } catch {
    stop.throwIfAborted();
  }
  // A rate-limited or empty feed must not force new installs onto the legacy baseline.
  if (!candidates.length && !lookup.aborted) {
    const pinned = Object.keys(knownReleases).sort((a, b) => compareVersions(b, a))[0];
    if (pinned && pinned !== baselineVersion)
      candidates.push({ version: pinned, archive: knownReleases[pinned][arch].archive });
  }
  for (const release of candidates) {
    if (lookup.aborted) break;
    try {
      return await install(
        root,
        release.version,
        arch,
        release.archive,
        lookup,
        async (workspace) => {
          await extractToWorkspace(workspace, arch, release, lookup);
          return knownReleases[release.version]?.[arch].files;
        },
      );
    } catch {
      stop.throwIfAborted();
    }
  }
  const baseline = knownReleases[baselineVersion][arch];
  return await install(root, baselineVersion, arch, baseline.archive, stop, async (workspace) => {
    await extractToWorkspace(
      workspace,
      arch,
      { version: baselineVersion, archive: baseline.archive },
      stop,
    );
    return baseline.files;
  });
}

async function readDriverStorage(userData: string) {
  const entries: ComputerStorageEntry[] = [];
  let partial = false;
  if (process.platform !== "win32") return { entries, partial };
  checkAbsolute(userData, "userData");
  if (!(await exists(userData))) return { entries, partial };
  const root = join(await realpath(userData), "cua-driver");
  if (!(await exists(root))) return { entries, partial };
  await checkDirectory(root);
  const signal = AbortSignal.timeout(8_000);
  for (const name of await readdir(root)) {
    if (name === "x86_64.lock" || name === "arm64.lock") continue;
    const match = /^(.+)-windows-(x86_64|arm64)$/.exec(name);
    if (!match || !compatibleVersion(match[1])) {
      partial = true;
      continue;
    }
    try {
      const version = match[1];
      const arch = match[2] === "arm64" ? "arm64" : "x86_64";
      const directory = join(root, name);
      await verifyCache(directory, arch, version, signal, false);
      let bytes = 0;
      for (const file of [...executableNames, receiptName]) {
        const path = join(directory, file);
        if (file === receiptName && !(await exists(path))) continue;
        await checkFile(path);
        bytes += (await lstat(path)).size;
      }
      entries.push({
        key: createHash("sha256").update(`cua-driver:${name}`).digest("hex"),
        kind: "driver",
        application: null,
        purpose: `cua-driver ${version} (${arch})`,
        bytes,
        lastUsedAt: null,
        protection: "readOnly",
      });
    } catch {
      partial = true;
    }
  }
  return { entries, partial };
}

export function storageForCuaDriver(userData: string) {
  return computerStorage({ userData, drivers: () => readDriverStorage(userData) });
}
