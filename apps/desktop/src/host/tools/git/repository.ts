import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { findGit, GitReadError, runGit } from "./process.ts";

const unsafe = () => new GitReadError("Unsupported Git repository layout or configuration.");
const same = (a: string, b: string) => relative(a, b) === "";
async function kind(path: string) {
  const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw unsafe();
  });
  if (!st) return null;
  if (st.isDirectory() && !st.isSymbolicLink()) return "dir";
  if (st.isFile() && !st.isSymbolicLink()) return "file";
  throw unsafe();
}

async function pointer(path: string) {
  if ((await kind(path)) !== "file") throw unsafe();
  const fd = await open(path, "r");
  try {
    const buf = Buffer.alloc(8192);
    const { bytesRead } = await fd.read(buf);
    const value = buf.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "");
    if (!value || bytesRead === buf.length || /[\0\r\n]/.test(value)) throw unsafe();
    return value;
  } finally {
    await fd.close();
  }
}

async function checkConfig(file: string, path: string, signal?: AbortSignal) {
  if (!(await kind(path))) return;
  // Parse from a neutral directory, without following includes or loading repository config.
  const res = await runGit(
    file,
    ["config", "--file", path, "--no-includes", "--null", "--list"],
    128 * 1024,
    false,
    { signal },
  );
  if (res.truncated) throw unsafe();
  for (const record of res.bytes.toString("utf8").split("\0")) {
    if (!record) continue;
    const [key, value] = record.split("\n", 2);
    // Limit local config to ordinary worktree settings and inert user/remote metadata.
    // In particular, no includeIf, filter drivers, redirected worktrees, partial clones or alternate refs.
    if (key === "core.bare" && value === "false") continue;
    if (
      /^core\.(repositoryformatversion|filemode|logallrefupdates|symlinks|ignorecase|autocrlf|eol|safecrlf|precomposeunicode|longpaths|protectntfs|protecthfs|hookspath|fsmonitor|untrackedcache)$/.test(
        key,
      )
    )
      continue;
    if (/^extensions\.(objectformat|worktreeconfig)$/.test(key)) continue;
    if (
      /^(user|alias|vp)\./.test(key) ||
      /^branch\..+\.(remote|merge|rebase|pushremote|description)$/.test(key) ||
      /^remote\..+\.(url|pushurl|fetch|push|tagopt)$/.test(key)
    )
      continue;
    if (key === "diff.external" || /^diff\..+\.(command|textconv)$/.test(key)) continue; // disabled on diff argv
    throw unsafe();
  }
}

type GitPeerBoundary = { commonDir: string; file: string };

async function readRepo(
  cwd: string,
  requireCanonical = false,
  peer?: GitPeerBoundary,
  signal?: AbortSignal,
) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw unsafe();
  const root = await realpath(cwd).catch(() => {
    throw unsafe();
  });
  if (requireCanonical && root !== cwd) throw unsafe();
  const file = peer?.file ?? (await findGit(root));
  const marker = join(root, ".git"),
    type = await kind(marker);
  if (!type) return null; // Never discover the containing repository.
  let gitDir = marker,
    common = marker;
  if (type === "file") {
    const line = await pointer(marker);
    if (!line.startsWith("gitdir: ")) throw unsafe();
    const declared = resolve(root, line.slice(8));
    const adminParent = dirname(declared);
    common = dirname(adminParent);
    // Reject unrelated admin paths before resolving or reading them.
    if (
      basename(adminParent) !== "worktrees" ||
      basename(common) !== ".git" ||
      (peer && !same(common, peer.commonDir))
    )
      throw unsafe();
    gitDir = await realpath(declared);
    // A real linked worktree has BOTH a canonical worktrees/<id> admin dir and a backlink.
    if (
      !same(gitDir, declared) ||
      !same(resolve(gitDir, await pointer(join(gitDir, "gitdir"))), marker) ||
      !same(resolve(gitDir, await pointer(join(gitDir, "commondir"))), common)
    )
      throw unsafe();
  } else {
    if (peer && !same(marker, peer.commonDir)) throw unsafe();
    if (await kind(join(marker, "commondir"))) throw unsafe();
  }
  for (const dir of new Set([gitDir, common])) {
    for (const name of ["HEAD", "index", "packed-refs", "shallow", "refs", "info", "objects"])
      await kind(join(dir, name));
  }
  if (
    (await kind(join(common, "objects"))) !== "dir" ||
    (await kind(join(gitDir, "HEAD"))) !== "file"
  )
    throw unsafe();
  for (const path of [
    "objects/info",
    "objects/pack",
    "refs/heads",
    "info/attributes",
    "info/exclude",
  ])
    await kind(join(common, path));
  for (const name of ["alternates", "http-alternates"])
    if (await kind(join(common, "objects", "info", name))) throw unsafe();
  await checkConfig(file, join(common, "config"), signal);
  await checkConfig(file, join(gitDir, "config.worktree"), signal);
  const config = [
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.untrackedCache=false",
    "-c",
    "core.attributesFile=/dev/null",
    "-c",
    "core.excludesFile=/dev/null",
    "-c",
    "core.quotePath=false",
  ];
  return {
    root,
    file,
    commonDir: common,
    args: [`--git-dir=${gitDir}`, `--work-tree=${root}`, ...config],
    indexArgs: [`--git-dir=${gitDir}`, "--bare", ...config],
  };
}

export function openRepo(cwd: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return readRepo(cwd, false, undefined, signal);
}

// Discover peers by matching registered roots against Git's actual worktree
// pointers and admin directories. Do not enumerate and follow unregistered backlinks.
export async function discoverRegisteredGitWorktreePaths(
  cwd: string,
  registeredPaths: readonly string[],
): Promise<string[]> {
  const source = await readRepo(cwd, true);
  if (!source) return [];
  const paths: string[] = [];
  for (const path of new Set(registeredPaths)) {
    if (same(path, source.root)) continue;
    const candidate = await readRepo(path, true, source).catch(() => null);
    if (candidate) paths.push(candidate.root);
  }
  return paths;
}

// A literal pathspec is not itself a filesystem boundary. Do not traverse reparse
// points or symlinked directories when Git would consult the working tree.
export async function checkFileParents(root: string, path: string) {
  let current = root;
  for (const part of path.split("/").slice(0, -1)) {
    current = join(current, part);
    const type = await kind(current);
    if (!type) break; // Deleted parent.
    if (type !== "dir" || !same(await realpath(current), current)) throw unsafe();
  }
}
