import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { runGit } from "./process.ts";
import { openRepo } from "./repository.ts";
import { excludeWindowsReparse, physical, readRaw, reserveGitMutation } from "./unstage.ts";

export type SnapshotTree = { repo: string; path: string; identity: string };

const unsafe = () =>
  new Error("Worktree snapshot identity, state or location could not be verified.");
const busy = () => new Error("Worktree must be clean, detached, unlocked and idle.");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
type Repo = NonNullable<Awaited<ReturnType<typeof openRepo>>>;

function canonical(path: string) {
  if (
    !isAbsolute(path) ||
    resolve(path) !== path ||
    dirname(path) === path ||
    /[\p{Cc}\p{Cf}]/u.test(path) ||
    (process.platform === "win32" && !/^[A-Za-z]:\\/.test(path))
  )
    throw unsafe();
  for (let dir = path; dirname(dir) !== dir; dir = dirname(dir)) {
    const part = basename(dir);
    if (
      /^\.git$/i.test(part) ||
      (process.platform === "win32" &&
        (/[. ]$|[<>:"|?*]/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)))
    )
      throw unsafe();
  }
}

function within(parent: string, child: string) {
  const rel = relative(parent, child);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

function exists(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

async function directoryId(path: string, checked: Set<string>) {
  const stat = await physical(path, "dir", checked);
  if (!stat?.ino) throw unsafe();
  return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
}

async function parents(path: string, checked: Set<string>, outsideGit = false) {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (!checked.has(dir)) await physical(dir, "dir", checked);
    if (outsideGit && (await exists(join(dir, ".git")))) throw unsafe();
    if (dirname(dir) === dir) break;
  }
}

// Enrollment is performed only by the parent at managed creation. A matching
// directory name or gitdir backlink alone cannot establish creation provenance.
async function inspect(repo: string, original: string, current: string) {
  for (const path of [repo, original, current]) canonical(path);
  if (within(repo, original) || within(original, repo)) throw unsafe();
  const checked = new Set<string>();
  await parents(repo, checked);
  await parents(original, checked, true);
  if (current !== original) await parents(current, checked, true);
  const repoId = await directoryId(repo, checked);
  const common = join(repo, ".git");
  const commonId = await directoryId(common, checked);
  if (await exists(join(common, "commondir"))) throw unsafe();
  const checkoutId = await directoryId(current, checked);
  const marker = join(current, ".git");
  const stat = await physical(marker, "file", checked);
  if (!stat) throw unsafe();
  const chunks: Buffer[] = [];
  await readRaw(marker, stat, 8192, (chunk) => chunks.push(Buffer.from(chunk)));
  const pointer = /^gitdir: ([^\0\r\n]+)(?:\r?\n)?$/.exec(utf8.decode(Buffer.concat(chunks)));
  if (!pointer) throw unsafe();
  const admin = resolve(current, pointer[1]);
  if (dirname(admin) !== join(common, "worktrees")) throw unsafe();
  await physical(dirname(admin), "dir", checked);
  const adminId = await directoryId(admin, checked);
  for (const name of ["gitdir", "commondir", "HEAD", "index"]) {
    await physical(join(admin, name), "file", checked);
  }
  const parentId = await directoryId(dirname(original), checked);
  await excludeWindowsReparse(checked);
  // openRepo also checks both Git backlinks and the repository config before
  // returning a fixed executable and arguments with hooks and fsmonitor disabled.
  const checkout = await openRepo(current);
  if (
    !checkout ||
    checkout.root !== current ||
    checkout.commonDir !== common ||
    checkout.args[0] !== `--git-dir=${admin}`
  )
    throw unsafe();
  const identity = createHash("sha256")
    .update(
      JSON.stringify([repo, original, admin, repoId, commonId, parentId, checkoutId, adminId]),
    )
    .digest("hex");
  return { checkout, admin, identity, checkoutId };
}

export async function captureWorktreeIdentity(repo: string, path: string): Promise<string> {
  return (await inspect(repo, path, path)).identity;
}

async function git(repo: Repo, args: string[], limit = 1024 * 1024) {
  const result = await runGit(repo.file, [...repo.args, ...args], limit);
  if (result.truncated || result.code !== 0) throw unsafe();
  return result.bytes;
}

const operation =
  /^(?:locked|MERGE_HEAD|MERGE_AUTOSTASH|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|BISECT_START|rebase-merge|rebase-apply|sequencer|AUTO_MERGE|.*\.lock)$/i;

async function ready(checkout: Repo, admin: string, destination: string) {
  for (const directory of [admin, checkout.commonDir]) {
    if ((await readdir(directory)).some((name) => operation.test(name))) throw busy();
  }
  const records = utf8.decode(await git(checkout, ["worktree", "list", "--porcelain", "-z"]));
  let detached = false;
  for (const record of records.split("\0\0")) {
    if (!record) continue;
    const [field, ...flags] = record.split("\0");
    if (!field.startsWith("worktree ")) throw unsafe();
    const path = field.slice(9);
    if (relative(path, destination) === "") throw unsafe(); // Even a prunable registration owns its path.
    if (relative(path, checkout.root) === "") {
      detached =
        flags.includes("detached") && !flags.some((flag) => /^(locked|prunable)( |$)/.test(flag));
    }
  }
  if (!detached) throw busy();
  // A normal status may hide assume-unchanged or skip-worktree entries. Decline
  // those indexes and submodules before consulting working-tree contents.
  const entries = (await git(checkout, ["ls-files", "-v", "--stage", "-z"])).toString("latin1");
  const candidates: string[] = [];
  for (const entry of entries.split("\0")) {
    if (!entry) continue;
    const match = /^H (100644|100755|120000) [0-9a-f]+ 0\t/.exec(entry);
    if (!match) throw busy();
    const name = entry.slice(match[0].length);
    // Deliberately narrow to ordinary ASCII root filenames. Git metadata, links
    // and directory traversal are never candidates for the optional allocation pass.
    if (
      match[1] !== "120000" &&
      candidates.length < 64 &&
      /^[A-Za-z0-9_-][A-Za-z0-9._ -]{0,180}$/.test(name)
    ) {
      candidates.push(name);
    }
  }
  const status = await git(checkout, [
    "status",
    "--porcelain=v1",
    "-z",
    "--ignored",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (status.length) throw busy();
  return candidates;
}

// Use a separate, time-limited process because the synchronous filesystem
// control can block. Only this fixed program is executable; paths are JSON data.
// The handle used for compression must itself match the selected file identity,
// deny concurrent writes/deletes, and reference one non-reparse NTFS file.
const ntfsCompression = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class SnapshotCompression {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
    public uint Volume, SizeHigh, SizeLow, Links, IdHigh, IdLow;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll")]
  static extern bool GetFileInformationByHandle(SafeFileHandle file, out Info info);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool GetVolumeInformationByHandleW(SafeFileHandle file, IntPtr name, uint length, out uint serial, out uint maxName, out uint flags, StringBuilder fs, uint capacity);
  [DllImport("kernel32.dll")]
  static extern bool DeviceIoControl(SafeFileHandle file, uint control, ref ushort format, uint length, IntPtr output, uint capacity, out uint written, IntPtr overlapped);
  public static bool Compress(string path, uint volume, ulong id, uint size) {
    // OPEN_EXISTING | FILE_FLAG_OPEN_REPARSE_POINT. Never follow a leaf link.
    using (var file = CreateFileW(path, 0xc0000000, 1, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero)) {
      Info info;
      if (file.IsInvalid || !GetFileInformationByHandle(file, out info) ||
          info.Volume != volume || (((ulong)info.IdHigh << 32) | info.IdLow) != id ||
          info.Links != 1 || info.SizeHigh != 0 || info.SizeLow != size ||
          (info.Attributes & 0x5e15) != 0) return false; // readonly, system, dir, sparse, reparse, compressed, offline, encrypted
      var fs = new StringBuilder(32);
      uint serial, maxName, flags, written;
      if (!GetVolumeInformationByHandleW(file, IntPtr.Zero, 0, out serial, out maxName, out flags, fs, 32) ||
          fs.ToString() != "NTFS" || (flags & 0x10) == 0) return false;
      ushort format = 1; // COMPRESSION_FORMAT_DEFAULT
      return DeviceIoControl(file, 0x9c040, ref format, 2, IntPtr.Zero, 0, out written, IntPtr.Zero);
    }
  }
}
'@
$completed = 0
foreach ($entry in (ConvertFrom-Json -InputObject $env:CODEXBUN_COMPRESSION_FILES)) {
  if ([SnapshotCompression]::Compress($entry.path, [uint32]$entry.volume, [uint64]$entry.id, [uint32]$entry.size)) { $completed++ }
}
if ($completed -eq 0) { exit 1 }
`;

async function compressSnapshot(root: string, candidates: string[], assertIdle: () => void) {
  const system = process.env.SystemRoot;
  if (
    process.platform !== "win32" ||
    !system ||
    !/^[A-Za-z]:\\/.test(system) ||
    resolve(system) !== system
  )
    return;
  const files = [];
  const checked = new Set<string>();
  let total = 0;
  for (const name of candidates) {
    const path = join(root, name);
    canonical(path);
    const stat = await physical(path, "file", checked, false).catch(() => null);
    if (!stat?.ino || stat.size < 65536n || stat.size > 8n * 1024n * 1024n) continue;
    const size = Number(stat.size);
    if (total + size > 32 * 1024 * 1024) continue;
    files.push({ path, volume: String(stat.dev), id: String(stat.ino), size });
    total += size;
    if (files.length === 16) break;
  }
  if (!files.length) return;
  assertIdle();
  const exe = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  await promisify(execFile)(
    exe,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(ntfsCompression, "utf16le").toString("base64"),
    ],
    {
      cwd: dirname(exe),
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 8192,
      env: {
        SystemRoot: system,
        WINDIR: system,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        CODEXBUN_COMPRESSION_FILES: JSON.stringify(files),
      },
    },
  );
}

// Directory creation leases in worktreeParent deny shared writes. Git for
// Windows needs write sharing on the destination parent for a child rename.
// Pin each ancestor against deletion/replacement while allowing that rename.
async function withMoveParents(
  from: string,
  to: string,
  write: (hold: (path: string) => void) => Promise<void>,
) {
  if (process.platform !== "win32" || typeof Bun === "undefined") return write(() => {});
  const { dlopen, ptr } = await import("bun:ffi");
  const kernel = dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "ptr"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  });
  const handles: bigint[] = [];
  function hold(path: string) {
    const name = Buffer.from(path + "\0", "utf16le");
    const handle = BigInt(
      kernel.symbols.CreateFileW(ptr(name), 0x81, 3, null, 3, 0x02200000, null),
    );
    if (!handle || handle === 0xffffffffffffffffn) throw unsafe();
    handles.push(handle);
  }
  try {
    const paths = new Set<string>();
    for (const leaf of [from, to]) {
      for (let dir = dirname(leaf); dirname(dir) !== dir; dir = dirname(dir)) paths.add(dir);
    }
    for (const path of [...paths].sort((a, b) => a.length - b.length)) hold(path);
    await write(hold);
  } finally {
    for (const handle of handles.reverse()) kernel.symbols.CloseHandle(handle);
    kernel.close();
  }
}

async function move(
  tree: SnapshotTree,
  snapshotPath: string,
  restore: boolean,
  assertIdle: () => void,
) {
  const { repo, path, identity } = tree;
  const from = restore ? snapshotPath : path;
  const to = restore ? path : snapshotPath;
  for (const location of [repo, path, snapshotPath]) canonical(location);
  if (
    within(path, snapshotPath) ||
    within(snapshotPath, path) ||
    within(repo, snapshotPath) ||
    within(snapshotPath, repo)
  )
    throw unsafe();
  assertIdle();
  const release = reserveGitMutation(repo);
  try {
    await withMoveParents(from, to, async (hold) => {
      const checked = new Set<string>();
      await parents(to, checked, true);
      await excludeWindowsReparse(checked);
      const { checkout, admin, checkoutId, identity: actual } = await inspect(repo, path, from);
      if (actual !== identity || (await exists(to))) throw unsafe();
      if (String((await lstat(dirname(to), { bigint: true })).dev) !== checkoutId[0])
        throw unsafe();
      const candidates = await ready(checkout, admin, to);
      assertIdle();
      const source = lstatSync(from, { bigint: true });
      if (
        String(source.ino) !== checkoutId[1] ||
        String(source.dev) !== checkoutId[0] ||
        String(source.birthtimeNs) !== checkoutId[2] ||
        lstatSync(to, { throwIfNoEntry: false })
      )
        throw unsafe();
      await git(checkout, ["worktree", "move", "--", from, to]);
      hold(to);
      if ((await inspect(repo, path, to)).identity !== identity || (await exists(from)))
        throw unsafe();
      if (!restore) {
        try {
          await compressSnapshot(to, candidates, assertIdle);
        } catch {
          // The verified move has committed. Transparent compression is optional.
          console.warn(
            "Worktree snapshot retained. NTFS compression was unavailable or incomplete.",
          );
        }
      }
    });
  } finally {
    release();
  }
}

/** Same-volume relocation into an absent entry of the parent's private recovery
 * directory. The move preserves space. NTFS compression may reduce allocation. */
export function reclaimWorktree(
  tree: SnapshotTree,
  snapshotPath: string,
  assertIdle: () => void,
): Promise<void> {
  return move(tree, snapshotPath, false, assertIdle);
}

/** Restore the enrolled directory and detached history at the original chat path. */
export function restoreWorktree(
  tree: SnapshotTree,
  snapshotPath: string,
  assertIdle: () => void,
): Promise<void> {
  return move(tree, snapshotPath, true, assertIdle);
}
