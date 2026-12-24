import type {
  GitComparisonEndpoint,
  GitComparisonHistory,
  GitComparisonPatch,
  GitComparisonRefs,
  GitComparisonSelection,
  GitComparisonStats,
  GitComparisonTip,
} from "@shared/git/gitComparison.ts";
import { GitReadError, runGit } from "./process.ts";
import { openReadRepo } from "./repository.ts";

const refLimit = 100;
const historyLimit = 50;
const fileLimit = 500;
const patchByteLimit = 128 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const unavailable = () => new GitReadError("无法安全读取 Git 历史比较。");
const stale = () => new GitReadError("所选分支或提交已失效，请刷新比较范围。");
type Repo = NonNullable<Awaited<ReturnType<typeof openReadRepo>>> & { signal?: AbortSignal };
// Window-owned single flights only. Ref validation always runs before joining.
export type ComparisonReads = {
  history: (
    oid: string,
    load: () => Promise<GitComparisonHistory>,
  ) => Promise<GitComparisonHistory>;
  stats: (key: string, load: () => Promise<GitComparisonStats>) => Promise<GitComparisonStats>;
};
type GitOutput = Awaited<ReturnType<typeof runGit>>;

function isOid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    (value.length === 40 || value.length === 64) &&
    !/[^0-9a-f]/.test(value)
  );
}

function records(result: GitOutput, separator: string) {
  // A killed, malformed, or undecodable read must never look like an empty or complete result.
  if (result.truncated) throw unavailable();
  if (!result.bytes.length) return [];
  const fields = decoder.decode(result.bytes).split(separator);
  if (fields.pop() !== "") throw unavailable();
  return fields;
}

async function read<T>(cwd: string, operation: (repo: Repo) => Promise<T>, signal?: AbortSignal) {
  try {
    const repo = await openReadRepo(cwd, signal);
    if (!repo) throw unavailable();
    return await operation({ ...repo, signal });
  } catch (error) {
    if (error instanceof GitReadError) throw error;
    throw unavailable();
  }
}

async function listRefs(repo: Repo): Promise<GitComparisonRefs> {
  const [headResult, refResult] = await Promise.all([
    runGit(
      repo.file,
      [...repo.indexArgs, "rev-parse", "--verify", "--quiet", "--end-of-options", "HEAD^{commit}"],
      256,
      true,
      { signal: repo.signal },
    ),
    runGit(
      repo.file,
      [
        ...repo.indexArgs,
        "for-each-ref",
        `--count=${refLimit + 1}`,
        "--sort=refname",
        "--format=%(refname)%09%(objectname)%09%(objecttype)",
        "refs/heads",
      ],
      128 * 1024,
      false,
      { signal: repo.signal },
    ),
  ]);
  const headFields = records(headResult, "\n");
  let head: GitComparisonTip | null = null;
  if (headResult.code === 0 && headFields.length === 1 && isOid(headFields[0]))
    head = { ref: "HEAD", oid: headFields[0] };
  else if (headResult.code !== 1 || headFields.length) throw unavailable();

  const rows = records(refResult, "\n");
  const refs = rows.slice(0, refLimit).map((record) => {
    const [ref, oid, type, ...extra] = record.split("\t");
    if (
      !ref.startsWith("refs/heads/") ||
      ref.length <= 11 ||
      !isOid(oid) ||
      type !== "commit" ||
      extra.length
    )
      throw unavailable();
    return { ref, oid };
  });
  return { head, refs, truncated: rows.length > refLimit };
}

function matchTip(catalog: GitComparisonRefs, tip: GitComparisonTip) {
  if (!isOid(tip?.oid) || typeof tip?.ref !== "string") throw stale();
  const current =
    tip.ref === "HEAD" ? catalog.head : catalog.refs.find((ref) => ref.ref === tip.ref);
  if (!current || current.oid !== tip.oid) throw stale();
  return current;
}

function listHistory(repo: Repo, oid: string, reads?: ComparisonReads) {
  const load = () => loadHistory(repo, oid);
  return reads ? reads.history(oid, load) : load();
}

async function loadHistory(repo: Repo, oid: string): Promise<GitComparisonHistory> {
  const result = await runGit(
    repo.file,
    [
      ...repo.indexArgs,
      "log",
      `--max-count=${historyLimit + 1}`,
      "--no-decorate",
      "--no-notes",
      "--no-show-signature",
      "--encoding=UTF-8",
      "--format=tformat:%H%x00%s",
      "-z",
      oid,
      "--",
    ],
    128 * 1024,
    false,
    { signal: repo.signal },
  );
  const fields = records(result, "\0");
  if (fields.length % 2 || fields.length > 2 * (historyLimit + 1) || fields[0] !== oid)
    throw unavailable();
  const commits: GitComparisonHistory["commits"] = [];
  const seen = new Set<string>();
  for (let i = 0; i < fields.length; i += 2) {
    const commitOid = fields[i];
    if (!isOid(commitOid) || commitOid.length !== oid.length || seen.has(commitOid))
      throw unavailable();
    seen.add(commitOid);
    commits.push({ oid: commitOid, subject: fields[i + 1] });
  }
  return { commits: commits.slice(0, historyLimit), truncated: commits.length > historyLimit };
}

function fileStats(
  repo: Repo,
  base: string,
  head: string,
  ignoreWhitespace: boolean | undefined,
  reads?: ComparisonReads,
) {
  const load = () => loadStats(repo, base, head, ignoreWhitespace);
  return reads ? reads.stats(`${base}:${head}:${ignoreWhitespace === true}`, load) : load();
}

async function loadStats(
  repo: Repo,
  base: string,
  head: string,
  ignoreWhitespaceChanges = false,
): Promise<GitComparisonStats> {
  // Compare two committed trees. No index/worktree arguments, pathspecs, or ref names are accepted here.
  const result = await runGit(
    repo.file,
    [
      ...repo.indexArgs,
      "-c",
      "core.bigFileThreshold=1m",
      "diff-tree",
      "--no-commit-id",
      "-r",
      "--numstat",
      ...(ignoreWhitespaceChanges === true ? ["--ignore-space-change"] : []),
      "-z",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--no-color",
      "--ignore-submodules=all",
      base,
      head,
      "--",
    ],
    256 * 1024,
    false,
    { signal: repo.signal },
  );
  const paths = new Set<string>();
  const files = records(result, "\0").map((record) => {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(record);
    if (!match || paths.has(match[3])) throw unavailable();
    const [, additions, deletions, path] = match;
    paths.add(path);
    if (additions === "-" && deletions === "-") return { path, lines: null };
    const added = Number(additions),
      removed = Number(deletions);
    if (!Number.isSafeInteger(added) || !Number.isSafeInteger(removed)) throw unavailable();
    return { path, lines: { added, removed } };
  });
  return { files: files.slice(0, fileLimit), truncated: files.length > fileLimit };
}

export function readGitComparisonRefs(cwd: string, signal?: AbortSignal) {
  return read(cwd, listRefs, signal);
}

export function readGitComparisonHistory(
  cwd: string,
  tip: GitComparisonTip,
  reads?: ComparisonReads,
  signal?: AbortSignal,
) {
  return read(
    cwd,
    async (repo) => {
      const selected = matchTip(await listRefs(repo), tip);
      return listHistory(repo, selected.oid, reads);
    },
    signal,
  );
}

async function resolveSelection(
  repo: Repo,
  selection: GitComparisonSelection,
  reads?: ComparisonReads,
) {
  const { base, head } = selection ?? {};
  if (!isOid(base?.commitOid) || !isOid(head?.commitOid)) throw stale();
  const catalog = await listRefs(repo);
  const baseTip = matchTip(catalog, base.tip);
  const headTip = matchTip(catalog, head.tip);
  const histories = new Map<string, Promise<GitComparisonHistory>>();
  async function resolveEndpoint(endpoint: GitComparisonEndpoint, tip: GitComparisonTip) {
    if (endpoint.commitOid === tip.oid) return tip.oid;
    let history = histories.get(tip.oid);
    if (!history) {
      history = listHistory(repo, tip.oid, reads);
      histories.set(tip.oid, history);
    }
    const commit = (await history).commits.find(({ oid }) => oid === endpoint.commitOid);
    if (!commit) throw stale();
    return commit.oid;
  }
  // Subsequent reads use exact commits even if the refs move after validation.
  return Promise.all([resolveEndpoint(base, baseTip), resolveEndpoint(head, headTip)]);
}

export function readGitComparisonStats(
  cwd: string,
  selection: GitComparisonSelection,
  reads?: ComparisonReads,
  signal?: AbortSignal,
) {
  return read(
    cwd,
    async (repo) => {
      const [from, to] = await resolveSelection(repo, selection, reads);
      return fileStats(repo, from, to, selection.ignoreWhitespaceChanges, reads);
    },
    signal,
  );
}

export function readGitComparisonPatch(
  cwd: string,
  selection: GitComparisonSelection,
  path: string,
  reads?: ComparisonReads,
  signal?: AbortSignal,
) {
  return read<GitComparisonPatch>(
    cwd,
    async (openedRepo) => {
      const notChanged = () => new GitReadError("此文件不在当前比较的变更列表中。");
      if (typeof path !== "string" || !path || path.includes("\0")) throw notChanged();
      const repo = {
        ...openedRepo,
        indexArgs: ["--no-literal-pathspecs", "--no-replace-objects", ...openedRepo.indexArgs],
      };
      const [from, to] = await resolveSelection(repo, selection, reads);
      const { files } = await fileStats(repo, from, to, selection.ignoreWhitespaceChanges, reads);
      const file = files.find((entry) => entry.path === path);
      if (!file) throw notChanged();

      // A literal pathspec also matches descendants when a file becomes a directory.
      // Exclude only that subtree, escaping each glob metacharacter in the verified path.
      const subtree = file.path.replace(/[?*[\]\\]/g, "\\$&");
      const result = await runGit(
        repo.file,
        [
          ...repo.indexArgs,
          "-c",
          "core.bigFileThreshold=1m",
          "diff-tree",
          "--no-commit-id",
          "-r",
          "--patch",
          ...(selection.ignoreWhitespaceChanges === true ? ["--ignore-space-change"] : []),
          "--no-ext-diff",
          "--no-textconv",
          "--no-renames",
          "--no-color",
          "--ignore-submodules=all",
          from,
          to,
          "--",
          `:(top,literal)${file.path}`,
          `:(top,exclude,glob)${subtree}/**`,
        ],
        patchByteLimit,
        true,
        { signal: repo.signal },
      );
      if (result.truncated) return { patch: null, truncated: true };
      if (result.code !== 0 || (!result.bytes.length && selection.ignoreWhitespaceChanges !== true))
        throw unavailable();
      return { patch: decoder.decode(result.bytes), truncated: false };
    },
    signal,
  );
}
