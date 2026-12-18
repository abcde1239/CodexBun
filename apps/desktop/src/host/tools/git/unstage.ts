import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { openRepo } from "./repository.ts";
import { runGit } from "./process.ts";

export type GitUnstageCandidate = {
  path: string;
  mode: string;
  baseBlob: string;
  stagedBlob: string;
};

const win = process.platform === "win32";
const maxFileBytes = 16 * 1024 * 1024;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const regularMode = /^(?:100644|100755)$/;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const reserved = new Set<string>();

export function reserveGitMutation(root: string) {
  const key = win ? root.toLowerCase() : root;
  if (reserved.has(key)) throw new Error("正在修改此仓库，请先等待操作结束。");
  reserved.add(key);
  return () => reserved.delete(key);
}
const unsupported = () => new Error("暂存变更已更新，或当前仓库不支持安全取消暂存。请刷新后检查。");

function safePath(path: string) {
  return (
    typeof path === "string" &&
    Buffer.byteLength(path) <= 4096 &&
    !/[\0\\]/.test(path) &&
    path
      .split("/")
      .every(
        (p) =>
          p &&
          p !== "." &&
          p !== ".." &&
          p.toLowerCase() !== ".git" &&
          (!win ||
            (!/\p{Cc}/u.test(p) &&
              !/[:<>"|?*]|[. ]$/.test(p) &&
              !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p))),
      )
  );
}

async function probe(path: string) {
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

export async function physical(
  path: string,
  type: "dir" | "file",
  paths: Set<string>,
  required = true,
) {
  const stat = await probe(path);
  if (!stat && !required) return null;
  if (
    !stat ||
    stat.isSymbolicLink() ||
    (type === "dir" ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) ||
    (await realpath(path)) !== path
  )
    throw unsupported();
  paths.add(path);
  return stat;
}

async function absent(path: string) {
  if (await probe(path)) throw unsupported();
}

async function physicalPath(root: string, path: string, paths: Set<string>, required: boolean) {
  const parts = path.split("/");
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = join(current, part);
    const stat = await physical(current, i === parts.length - 1 ? "file" : "dir", paths, required);
    if (!stat || i === parts.length - 1) return stat;
  }
  return null;
}

// lstat/realpath reject links and junctions, but do not expose every Windows reparse tag.
// Ask the built-in Windows file-attribute API through stock PowerShell. Paths are data, never script.
export async function excludeWindowsReparse(paths: Set<string>) {
  if (!win || !paths.size) return;
  const system = process.env.SystemRoot;
  if (!system || !/^[A-Za-z]:\\/.test(system) || resolve(system) !== system) throw unsupported();
  const exe = join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const data = Buffer.from([...paths].join("\0"), "utf8").toString("base64");
  if (data.length > 28_000) throw unsupported();
  const script = `
$ErrorActionPreference = 'Stop'
try {
  $paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:CODEXBUN_UNSTAGE_PATHS))
  foreach ($p in ($paths -split [char]0)) {
    if (([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { exit 2 }
  }
} catch { exit 3 }
exit 0`;
  await new Promise<void>((accept, reject) => {
    execFile(
      exe,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64"),
      ],
      {
        cwd: dirname(exe),
        env: { SystemRoot: system, WINDIR: system, CODEXBUN_UNSTAGE_PATHS: data },
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 8192,
      },
      (error) => (error ? reject(unsupported()) : accept()),
    );
  });
}

const stamp = (s: BigIntStats) =>
  `${s.dev}:${s.ino}:${s.mode}:${s.nlink}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;

async function checkStamp(path: string, expected: BigIntStats) {
  const actual = await probe(path);
  if (!actual?.isFile() || stamp(actual) !== stamp(expected)) throw unsupported();
}

export async function readRaw(
  path: string,
  stat: BigIntStats,
  limit: number,
  consume: (bytes: Buffer) => void,
) {
  if (stat.size > BigInt(limit)) throw unsupported();
  const fd = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (stamp(await fd.stat({ bigint: true })) !== stamp(stat)) throw unsupported();
    const size = Number(stat.size);
    const buffer = Buffer.alloc(Math.min(64 * 1024, size + 1));
    let total = 0;
    while (total <= size) {
      const { bytesRead } = await fd.read(
        buffer,
        0,
        Math.min(buffer.length, size + 1 - total),
        null,
      );
      if (!bytesRead) break;
      total += bytesRead;
      if (total > size) throw unsupported();
      consume(buffer.subarray(0, bytesRead));
    }
    if (total !== size || stamp(await fd.stat({ bigint: true })) !== stamp(stat))
      throw unsupported();
  } finally {
    await fd.close();
  }
}

async function readRef(path: string, stat: BigIntStats) {
  const chunks: Buffer[] = [];
  await readRaw(path, stat, 4096, (bytes) => chunks.push(Buffer.from(bytes)));
  return utf8.decode(Buffer.concat(chunks)).replace(/\r?\n$/, "");
}

const blockedAdminEntries = [
  "index.lock",
  "commondir",
  "config.worktree",
  "shallow",
  "shallow.lock",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "REBASE_HEAD",
  "BISECT_START",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
  "info/sparse-checkout",
  "objects/info/alternates",
  "objects/info/http-alternates",
];

async function inspect(root: string, path: string) {
  const checked = new Set<string>();
  const ancestors = [root];
  while (dirname(ancestors[ancestors.length - 1]) !== ancestors[ancestors.length - 1]) {
    ancestors.push(dirname(ancestors[ancestors.length - 1]));
    if (ancestors.length > 128) throw unsupported();
  }
  for (const dir of ancestors.reverse()) await physical(dir, "dir", checked);

  const admin = join(root, ".git");
  await physical(admin, "dir", checked); // No gitdir pointer or linked worktree.
  await physical(join(admin, "objects"), "dir", checked);
  for (const dir of ["refs", "info", "objects/info", "objects/pack"]) {
    await physical(join(admin, dir), "dir", checked, false);
  }
  for (const file of ["config", "packed-refs", "info/attributes", "info/exclude"]) {
    await physical(join(admin, file), "file", checked, false);
  }
  const headPath = join(admin, "HEAD");
  const indexPath = join(admin, "index");
  const headStat = await physical(headPath, "file", checked);
  const index = await physical(indexPath, "file", checked);
  const working = await physicalPath(root, path, checked, true);
  if (!headStat || !index || index.size > BigInt(maxFileBytes) || !working) throw unsupported();
  await excludeWindowsReparse(checked);
  for (const entry of blockedAdminEntries) await absent(join(admin, entry));

  const extra = new Set<string>();
  const head = await readRef(headPath, headStat);
  let loose: { path: string; stat: BigIntStats } | undefined;
  if (!oid.test(head)) {
    const ref = head.startsWith("ref: refs/heads/") ? head.slice(5) : "";
    if (!safePath(ref) || /[\r\n]/.test(ref)) throw unsupported();
    const stat = await physicalPath(admin, ref, extra, false);
    if (stat) loose = { path: join(admin, ref), stat };
  }
  const packPath = join(admin, "objects", "pack");
  if (checked.has(packPath)) {
    let count = 0;
    for await (const entry of await opendir(packPath)) {
      if (++count > 256 || entry.name.endsWith(".promisor")) throw unsupported();
      await physical(join(packPath, entry.name), "file", extra);
    }
  }
  await excludeWindowsReparse(extra);
  if (loose && !oid.test(await readRef(loose.path, loose.stat))) throw unsupported();
  return { admin, indexPath, index, working };
}

export async function unstageSelectedGitFile(
  cwd: string,
  expected: GitUnstageCandidate,
  assertSelected: () => void,
): Promise<{ unstaged: true }> {
  if (
    !isAbsolute(cwd) ||
    resolve(cwd) !== cwd ||
    !safePath(expected.path) ||
    !regularMode.test(expected.mode) ||
    !oid.test(expected.baseBlob) ||
    !oid.test(expected.stagedBlob) ||
    expected.baseBlob.length !== expected.stagedBlob.length ||
    expected.baseBlob === expected.stagedBlob
  )
    throw unsupported();

  const release = reserveGitMutation(cwd);
  let resetStarted = false;
  try {
    assertSelected();
    const { path, mode, baseBlob, stagedBlob } = expected;
    const layout = await inspect(cwd, path);
    const repo = await openRepo(cwd); // Isolated config, hooks, fsmonitor, alternates and fetching.
    if (!repo || repo.root !== cwd || repo.args[0] !== `--git-dir=${layout.admin}`)
      throw unsupported();
    const indexGit = async (args: string[], limit: number) => {
      const result = await runGit(repo.file, [...repo.indexArgs, ...args], limit);
      if (result.truncated || result.code !== 0) throw unsupported();
      return result.bytes;
    };
    const readHead = async () => {
      const text = (await indexGit(["rev-parse", "--verify", "HEAD^{commit}"], 128)).toString(
        "ascii",
      );
      const id = text.replace(/\r?\n$/, "");
      if (!oid.test(id) || id.length !== stagedBlob.length) throw unsupported();
      return id;
    };
    const head = await readHead();
    if ((await indexGit(["rev-parse", "--shared-index-path"], 4096)).length) throw unsupported();
    const rows = utf8
      .decode(await indexGit(["ls-files", "--sparse", "--stage", "-v", "-z"], 4 * 1024 * 1024))
      .split("\0");
    if (rows.pop() !== "") throw unsupported();
    let matches = 0;
    for (const row of rows) {
      const match =
        /^([A-Za-z]) (100644|100755|120000|160000|040000) ([0-9a-f]+) ([0-3])\t(.+)$/s.exec(row);
      if (!match || match[2] === "040000" || match[3].length !== head.length || match[4] !== "0")
        throw unsupported();
      if (match[5].startsWith(`${path}/`)) throw unsupported();
      if (match[5] === path) {
        if (++matches !== 1 || match[1] !== "H" || match[2] !== mode || match[3] !== stagedBlob)
          throw unsupported();
      }
    }
    if (matches !== 1) throw unsupported();

    const diff = await indexGit(
      [
        "diff-index",
        "--cached",
        "--raw",
        "-z",
        "--no-abbrev",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ita-invisible-in-index",
        head,
        "--",
        path,
      ],
      8192,
    );
    if (!diff.equals(Buffer.from(`:${mode} ${mode} ${baseBlob} ${stagedBlob} M\0${path}\0`)))
      throw unsupported();

    // Byte equality is conservative by design: do not run status, clean filters, or EOL conversion.
    const workingPath = join(cwd, path);
    if (!win && Boolean(layout.working.mode & 0o100n) !== (mode === "100755")) throw unsupported();
    const hash = createHash(head.length === 40 ? "sha1" : "sha256");
    hash.update(`blob ${layout.working.size}\0`);
    await readRaw(workingPath, layout.working, maxFileBytes, (bytes) => {
      hash.update(bytes);
    });
    if (hash.digest("hex") !== stagedBlob || (await readHead()) !== head) throw unsupported();
    await checkStamp(workingPath, layout.working);
    await checkStamp(layout.indexPath, layout.index);
    await absent(join(layout.admin, "index.lock"));
    assertSelected();

    // External writers are outside this contract: the preflight is not an atomic CAS.
    // Do not retry an index-lock failure or an indeterminate command outcome.
    resetStarted = true;
    const result = await runGit(
      repo.file,
      [...repo.args, "reset", "--quiet", "--no-refresh", head, "--", path],
      8192,
    );
    if (result.truncated || result.code !== 0) throw unsupported();
    return { unstaged: true };
  } catch {
    if (resetStarted) throw new Error("无法确认取消暂存结果。请手动刷新并检查，不会自动重试。");
    throw unsupported();
  } finally {
    release();
  }
}
