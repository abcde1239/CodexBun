import { createHash } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { GitReadError, runGit } from "./process.ts";

const unsafe = () => new GitReadError("Unsupported Git repository layout or configuration.");
async function configExists(path: string) {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw unsafe();
  });
  if (!stat) return false;
  if (!stat.isFile() || stat.isSymbolicLink()) throw unsafe();
  return true;
}

// Cache only successful parsing of a bounded byte sequence, never repository trust.
// Reread on every preview: timestamp and size cannot identify a config revision.
let lastPreviewConfig:
  | { file: string; path: string; digest: string; hasMerge: boolean }
  | undefined;
async function previewConfigBytes(path: string) {
  const fd = await open(path, "r");
  try {
    const { size } = await fd.stat();
    if (!size || size > 64 * 1024) return;
    const bytes = Buffer.alloc(size + 1);
    const { bytesRead } = await fd.read(bytes);
    if (bytesRead !== size) throw unsafe();
    const data = bytes.subarray(0, size);
    if (!data.includes(0) && !data.includes(26)) return data;
  } finally {
    await fd.close();
  }
}

export async function checkConfig(
  file: string,
  path: string,
  signal?: AbortSignal,
  preview = false,
) {
  if (!(await configExists(path))) return false;
  const stdin = preview ? await previewConfigBytes(path) : undefined;
  const digest = stdin && createHash("sha256").update(stdin).digest("hex");
  if (
    digest &&
    lastPreviewConfig?.file === file &&
    lastPreviewConfig.path === path &&
    lastPreviewConfig.digest === digest
  )
    return lastPreviewConfig.hasMerge;
  // Parse the exact bytes we hashed, not a possibly replaced file.
  // Parse from a neutral directory, without following includes or loading repository config.
  const res = await runGit(
    file,
    ["config", "--file", stdin ? "-" : path, "--no-includes", "--null", "--list"],
    128 * 1024,
    false,
    { signal, stdin },
  );
  if (res.truncated) throw unsafe();
  let hasMerge = false;
  for (const record of res.bytes.toString("utf8").split("\0")) {
    if (!record) continue;
    const [key, value] = record.split("\n", 2);
    if (key.startsWith("branch.") && key.endsWith(".merge")) hasMerge = true;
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
  if (stdin && digest) {
    // A replacement during parsing must not be used by the next Git command.
    if (!(await configExists(path)) || !(await previewConfigBytes(path))?.equals(stdin))
      throw unsafe();
    lastPreviewConfig = { file, path, digest, hasMerge };
  }
  return hasMerge;
}
