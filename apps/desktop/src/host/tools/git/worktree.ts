import { isAbsolute, win32 } from "node:path";
import type {
  GitDiffSelection,
  GitEntry,
  GitPushUpstream,
  GitWorktreeStatus,
  GitWorktreeDiff,
} from "@shared/git/gitWorktree.ts";
import { checkFileParents, openReadRepo } from "./repository.ts";
import { GitReadError, runGit } from "./process.ts";

type Repo = NonNullable<Awaited<ReturnType<typeof openReadRepo>>>;
const unsupported = () => new GitReadError("This Git change cannot be displayed safely.");
const stale = () => new GitReadError("No matching current Git change. Refresh the file list.");
const conflicts = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const filename = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function allowedPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    !isAbsolute(path) &&
    !win32.isAbsolute(path) &&
    !/^[A-Za-z]:/.test(path) &&
    !/[\0\\]/.test(path) &&
    path
      .split("/")
      .every((part) => part && part !== "." && part !== ".." && part.toLowerCase() !== ".git")
  );
}

async function entries(repo: Repo, scope: "all" | "tracked", signal?: AbortSignal) {
  // Keep independent index/worktree columns. -z emits destination then source for a rename.
  const result = await runGit(
    repo.file,
    [
      ...repo.args,
      // Git for Windows can reuse directory metadata within this scan only.
      ...(process.platform === "win32" ? ["-c", "core.fscache=true"] : []),
      "status",
      "--porcelain=v1",
      "-z",
      scope === "all" ? "--untracked-files=all" : "--untracked-files=no",
      "--ignore-submodules=all",
      "--renames",
    ],
    512 * 1024,
    false,
    { signal },
  );
  const list: GitEntry[] = [];
  let offset = 0,
    truncated = result.truncated;
  function field() {
    const end = result.bytes.indexOf(0, offset);
    if (end < 0) {
      if (!truncated) throw unsupported();
      return null;
    }
    const text = filename.decode(result.bytes.subarray(offset, end));
    offset = end + 1;
    return text;
  }
  while (offset < result.bytes.length) {
    const value = field();
    if (value === null) break;
    if (value.length < 4 || value[2] !== " ") throw unsupported();
    const xy = value.slice(0, 2),
      path = value.slice(3);
    const originalPath = /[RC]/.test(xy) ? field() : undefined;
    if (originalPath === null) break;
    const add = (group: GitEntry["group"], status: string) =>
      list.push({
        path,
        group,
        status,
        ...(originalPath && /[RC]/.test(status) ? { originalPath } : {}),
      });
    if (xy === "??") add("untracked", "?");
    else if (conflicts.has(xy)) add("unstaged", xy);
    else {
      if (xy[0] !== " ") add("staged", xy[0]);
      if (xy[1] !== " ") add("unstaged", xy[1]);
    }
    if (list.length >= 1000) {
      truncated ||= offset < result.bytes.length || list.length > 1000;
      break;
    }
  }
  return { entries: list.slice(0, 1000), truncated };
}

// One bounded index-only comparison per eligible status read, never per file preview.
// Keep the raw modes/status/names and line counts in the same Git invocation.
async function stagedLines(
  repo: Repo,
  snapshot: Awaited<ReturnType<typeof entries>>,
  signal?: AbortSignal,
) {
  const files = snapshot.entries;
  if (
    snapshot.truncated ||
    !files.length ||
    files.length > 32 ||
    files.some(
      (e) => e.group !== "staged" || !["A", "M", "D"].includes(e.status) || !allowedPath(e.path),
    ) ||
    files.reduce((size, e) => size + Buffer.byteLength(e.path) + 1, 0) > 8192
  )
    return;
  try {
    const result = await runGit(
      repo.file,
      [
        ...repo.indexArgs,
        "-c",
        "core.bigFileThreshold=1m",
        "diff",
        "--cached",
        "--raw",
        "--numstat",
        "-z",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--ignore-submodules=all",
        "--",
        ...files.map((e) => e.path),
      ],
      32 * 1024,
      false,
      { signal },
    );
    if (result.truncated) return;
    const fields = filename.decode(result.bytes).split("\0");
    if (fields.pop() !== "" || fields.length !== files.length * 3) return;
    const expected = new Map(files.map((e) => [e.path, e.status]));
    const paths = new Set<string>();
    for (let i = 0; i < files.length; i++) {
      const raw =
        /^:(?:100644|100755|000000) (?:100644|100755|000000) [0-9a-f]+ [0-9a-f]+ ([AMD])$/.exec(
          fields[i * 2],
        );
      const path = fields[i * 2 + 1];
      if (!raw || expected.get(path) !== raw[1] || paths.has(path)) return;
      paths.add(path);
    }
    let added = 0,
      removed = 0;
    for (const field of fields.slice(files.length * 2)) {
      const match = /^(\d+)\t(\d+)\t(.+)$/s.exec(field);
      // A binary pair is reported as -/-; never substitute zero or partial totals.
      if (!match || !paths.delete(match[3])) return;
      added += Number(match[1]);
      removed += Number(match[2]);
    }
    if (!paths.size && Number.isSafeInteger(added) && Number.isSafeInteger(removed))
      return { added, removed };
  } catch {
    // Best effort: a changing index or an unavailable statistic must not hide the file list.
  }
}

// Keep diagnostics (which may contain paths, config values or repository data) inside the host.
async function safeRead<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof GitReadError) throw error;
    throw new Error("Unable to read this Git worktree.");
  }
}

async function pushUpstream(
  repo: Repo,
  ref: string,
  signal?: AbortSignal,
): Promise<GitPushUpstream | undefined> {
  try {
    const result = await runGit(
      repo.file,
      [
        ...repo.indexArgs,
        "for-each-ref",
        "--count=1",
        "--format=%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)",
        "--",
        ref,
      ],
      2048,
      false,
      { signal },
    );
    if (result.truncated) return;
    const [local, oid, remote, target] = filename.decode(result.bytes).trimEnd().split("\0");
    // Keep the generated terminal arguments safe to read and paste without quoting.
    if (
      local === ref &&
      /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid) &&
      /^[a-z0-9][a-z0-9._/-]{0,99}$/i.test(remote) &&
      /^refs\/heads\/[a-z0-9._/-]{1,175}$/i.test(target)
    )
      return { remote, ref: target, oid };
  } catch {
    // A workspace can still expose its change list when local upstream metadata is unavailable.
  }
}

export function readGitStatus(cwd: string, signal?: AbortSignal): Promise<GitWorktreeStatus> {
  return safeRead(async () => {
    const repo = await openReadRepo(cwd, signal);
    if (!repo) return { isRepository: false, branch: null, entries: [], truncated: false };
    // Resolve upstream while status enumerates files, without delaying either branch.
    const [headInfo, changes] = await Promise.all([
      runGit(repo.file, [...repo.args, "symbolic-ref", "--quiet", "HEAD"], 8192, true, {
        signal,
      }).then(async (head) => {
        if (head.truncated) throw unsupported();
        if (head.code !== 0) return { branch: null };
        const ref = filename.decode(head.bytes).replace(/\r?\n$/, "");
        if (!ref.startsWith("refs/heads/")) throw unsupported();
        const upstream = repo.mayHaveUpstream ? await pushUpstream(repo, ref, signal) : undefined;
        return { branch: ref.slice(11), ...(upstream && { pushUpstream: upstream }) };
      }),
      entries(repo, "all", signal).then(async (snapshot) => ({
        snapshot,
        lines: await stagedLines(repo, snapshot, signal),
      })),
    ]);
    signal?.throwIfAborted();
    const { snapshot, lines } = changes;
    return {
      isRepository: true,
      ...headInfo,
      ...snapshot,
      ...(lines && { stagedLines: lines }),
    };
  });
}

export function readGitDiff(
  cwd: string,
  selection: GitDiffSelection,
  ignoreWhitespaceChanges = false,
  onUnstageCandidate?: (candidate: import("./unstage.ts").GitUnstageCandidate) => void,
  options?: { signal: AbortSignal; listedModification: boolean; strictUtf8?: boolean },
): Promise<GitWorktreeDiff> {
  return safeRead(async () => {
    if (typeof ignoreWhitespaceChanges !== "boolean") throw unsupported();
    const { path, group } = selection ?? {};
    if (!allowedPath(path) || (group !== "staged" && group !== "unstaged")) throw stale();
    const signal = options?.signal;
    const repo = await openReadRepo(cwd, signal);
    if (!repo) throw stale();
    await checkFileParents(repo.root, path);
    // Only an unstaged modification from this window's complete list can use
    // the raw patch as its live check. Never take this shortcut for writes.
    const verifyModification = group === "unstaged" && options?.listedModification;
    const needsFullStatus = group === "staged" && onUnstageCandidate !== undefined;
    const current = verifyModification
      ? undefined
      : await entries(repo, needsFullStatus ? "all" : "tracked", signal);
    const entry = current?.entries.find((e) => e.path === path && e.group === group);
    if (!verifyModification && !entry) throw stale();
    if (entry && !["A", "D", "M", "T"].includes(entry.status)) throw unsupported();
    // Even a literal pathspec can select descendants in a file-to-directory replacement.
    const args = [
      ...repo.args,
      "diff",
      ...(group === "staged" ? ["--cached", ...(onUnstageCandidate ? ["--no-abbrev"] : [])] : []),
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--ignore-submodules=all",
      "--no-color",
    ];
    // The raw names and patch must describe the SAME diff, not two racy invocations.
    const maxPatch = 128 * 1024;
    const readPatch = (filter: boolean) =>
      runGit(
        repo.file,
        [
          ...args,
          ...(filter ? ["--ignore-space-change"] : []),
          "--patch-with-raw",
          "-z",
          "--",
          path,
        ],
        maxPatch + 8192,
        false,
        { signal },
      );
    function parsePatch(patch: Awaited<ReturnType<typeof readPatch>>) {
      const headerEnd = patch.bytes.indexOf(0);
      const pathEnd = patch.bytes.indexOf(0, headerEnd + 1);
      const header = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([ADMT])$/.exec(
        patch.bytes.toString("ascii", 0, headerEnd),
      );
      if (
        headerEnd < 0 ||
        pathEnd < 0 ||
        patch.bytes[pathEnd + 1] !== 0 ||
        !patch.bytes.subarray(headerEnd + 1, pathEnd).equals(Buffer.from(path)) ||
        !header ||
        (verifyModification && header[5] !== "M")
      )
        throw stale();
      return {
        body: patch.bytes.subarray(pathEnd + 2),
        sameMode: header[1] === header[2],
        mode: header[2],
        baseBlob: header[3],
        stagedBlob: header[4],
        status: header[5],
      };
    }
    const baseline = await readPatch(false);
    const original = parsePatch(baseline);
    function offerUnstage() {
      if (
        group !== "staged" ||
        !onUnstageCandidate ||
        !current ||
        current.truncated ||
        baseline.truncated ||
        entry?.status !== "M" ||
        original.status !== "M" ||
        !original.sameMode ||
        !/^(100644|100755)$/.test(original.mode) ||
        !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(original.stagedBlob) ||
        original.baseBlob.length !== original.stagedBlob.length ||
        original.baseBlob === original.stagedBlob ||
        current.entries.some((row) => row.path === path && row.group !== "staged")
      )
        return;
      onUnstageCandidate({
        path,
        mode: original.mode,
        baseBlob: original.baseBlob,
        stagedBlob: original.stagedBlob,
      });
    }
    const patch = ignoreWhitespaceChanges ? await readPatch(true) : baseline;
    // With -b, Git can omit the raw entry as well as the patch. Empty output
    // alone cannot distinguish a filtered text edit from a disappearing file.
    if (
      ignoreWhitespaceChanges &&
      !patch.truncated &&
      (patch.bytes.length === 0 || (patch.bytes.length === 1 && patch.bytes[0] === 0))
    ) {
      if (baseline.truncated) throw unsupported();
      if (
        (!verifyModification && entry?.status !== "M") ||
        original.status !== "M" ||
        !original.sameMode ||
        !original.body.includes("\n@@ ")
      )
        throw stale();
      const after = await readPatch(false);
      if (after.truncated || !after.bytes.equals(baseline.bytes)) throw stale();
      offerUnstage();
      return { text: "", truncated: false, whitespaceOnly: true };
    }
    const shown = patch === baseline ? original : parsePatch(patch);
    const { body } = shown;
    const truncated = patch.truncated || body.length > maxPatch;
    if (
      !truncated &&
      shown.baseBlob === original.baseBlob &&
      shown.stagedBlob === original.stagedBlob
    )
      offerUnstage();
    return {
      text: new TextDecoder("utf-8", { fatal: options?.strictUtf8 }).decode(
        body.subarray(0, maxPatch),
        { stream: truncated },
      ),
      truncated,
    };
  });
}
