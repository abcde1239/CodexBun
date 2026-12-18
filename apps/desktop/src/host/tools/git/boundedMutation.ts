import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, opendir, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type {
  GitBoundedMutation,
  GitBoundedMutationResult,
} from "@shared/git/gitBoundedMutation.ts";
import type { GitComparisonTip } from "@shared/git/gitComparison.ts";
import { excludeWindowsReparse, physical, readRaw, reserveGitMutation } from "./unstage.ts";
import { assertNoRepositoryMutationHooks } from "./mutationPolicy.ts";
import { openRepo } from "./repository.ts";
import { runGit } from "./process.ts";
import { readGitDiff, readGitStatus } from "./worktree.ts";
import {
  withWorktreeDirectories,
  worktreeParentIdentity,
  type ResolveWorktreeParent,
} from "./worktreeParent.ts";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafe = () => new Error("Git 状态已更改，或该操作超出支持范围。请刷新并检查仓库。");
const label = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  !!value.trim() &&
  value.length <= max &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const simplePath = (value: unknown): value is string =>
  label(value, 180) &&
  value
    .split("/")
    .every(
      (part) =>
        !!part &&
        !/[\\:<>"|?*]/.test(part) &&
        !/[. ]$/.test(part) &&
        !/^(?:\.git(?:modules)?$|git~\d|con(?:\.|$)|prn(?:\.|$)|aux(?:\.|$)|nul(?:\.|$)|(?:com|lpt)[1-9¹²³](?:\.|$))/i.test(
          part,
        ),
    );
const maxFileBytes = 1024 * 1024;
const maxIndexBytes = 16 * maxFileBytes;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function readBytes(
  path: string,
  file: NonNullable<Awaited<ReturnType<typeof physical>>>,
  limit: number,
) {
  const chunks: Buffer[] = [];
  await readRaw(path, file, limit, (bytes) => chunks.push(Buffer.from(bytes)));
  return Buffer.concat(chunks);
}

const stopped = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "REBASE_HEAD",
  "BISECT_START",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
  "shallow",
  "config.worktree",
  "info/sparse-checkout",
  "index.lock",
];

async function exists(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw unsafe();
    return null;
  });
}

export async function isBoundedGitRoot(root: string): Promise<boolean> {
  return (await lstat(join(root, ".git")).catch(() => null))?.isDirectory() === true;
}

async function prepare(
  root: string,
  action: GitBoundedMutation,
  worktreeBase?: GitComparisonTip,
  resolveWorktreeParent?: ResolveWorktreeParent,
) {
  if (
    worktreeBase !== undefined &&
    (action?.kind !== "worktree" ||
      !worktreeBase ||
      worktreeBase.ref !== `refs/heads/${action.branch}` ||
      typeof worktreeBase.oid !== "string" ||
      !oid.test(worktreeBase.oid))
  )
    throw unsafe();
  if (!label(root, 400) || !action || typeof action !== "object") throw unsafe();
  const checked = new Set<string>();
  const repositoryIdentity: string[] = [];
  for (let dir = root; ; dir = dirname(dir)) {
    const stat = await physical(dir, "dir", checked);
    if (dir === root && stat) repositoryIdentity.push(stat.dev.toString(), stat.ino.toString());
    if (dirname(dir) === dir) break;
  }
  const admin = join(root, ".git");
  const adminStat = await physical(admin, "dir", checked);
  if (adminStat) repositoryIdentity.push(adminStat.dev.toString(), adminStat.ino.toString());
  for (const dir of [
    "objects",
    "objects/info",
    "objects/pack",
    "refs",
    "refs/heads",
    "info",
    "worktrees",
    "logs",
    "logs/refs",
    "logs/refs/heads",
  ])
    await physical(join(admin, dir), "dir", checked, false);
  for (const file of [
    "HEAD",
    "config",
    "packed-refs",
    "logs/HEAD",
    "info/attributes",
    "info/exclude",
  ])
    await physical(join(admin, file), "file", checked, file === "HEAD");
  for (const name of stopped) if (await exists(join(admin, name))) throw unsafe();
  await excludeWindowsReparse(checked);
  const repo = await openRepo(root);
  if (
    !repo ||
    repo.root !== root ||
    repo.commonDir !== admin ||
    repo.args[0] !== `--git-dir=${admin}`
  )
    throw unsafe();
  if (action.kind === "commit" || action.kind === "worktree")
    await assertNoRepositoryMutationHooks(admin);
  const git = async (
    args: string[],
    limit = 8192,
    indexOnly = false,
    input?: Parameters<typeof runGit>[4],
  ) => {
    const result = await runGit(
      repo.file,
      [...(indexOnly ? repo.indexArgs : repo.args), ...args],
      limit,
      false,
      input,
    );
    if (result.truncated || result.code !== 0) throw unsafe();
    return utf8.decode(result.bytes);
  };
  const ref =
    worktreeBase?.ref ?? (await git(["symbolic-ref", "--quiet", "HEAD"], 512, true)).trimEnd();
  const branch = ref.slice(11);
  if (
    !ref.startsWith("refs/heads/") ||
    !simplePath(branch) ||
    ((action.kind === "commit" || action.kind === "worktree") && branch !== action.branch)
  )
    throw unsafe();
  if (worktreeBase) await git(["check-ref-format", ref], 512, true);
  // Reject symbolic/symlinked or redirected target refs. A packed branch may have no loose ref yet.
  let refDir = admin;
  for (const name of ref.split("/").slice(0, -1)) {
    refDir = join(refDir, name);
    if (!(await physical(refDir, "dir", checked, false))) break;
  }
  const logRoot = join(admin, "logs");
  let logDir = logRoot;
  for (const name of ref.split("/").slice(0, -1)) {
    logDir = join(logDir, name);
    if (!(await physical(logDir, "dir", checked, false))) break;
  }
  await physical(join(logRoot, ref), "file", checked, false);
  const refPath = join(admin, ref);
  const loose = await physical(refPath, "file", checked, false);
  if (loose) {
    let text = "";
    await readRaw(refPath, loose, 80, (bytes) => {
      text += bytes.toString("ascii");
    });
    if (!oid.test(text.trimEnd())) throw unsafe();
  }
  const head = (
    await git(
      ["rev-parse", "--verify", "--end-of-options", `${worktreeBase ? ref : "HEAD"}^{commit}`],
      128,
      true,
    )
  ).trimEnd();
  if (!oid.test(head) || (worktreeBase && worktreeBase.oid !== head)) throw unsafe();

  const indexPath = join(admin, "index");
  const index = await physical(indexPath, "file", checked, action.kind !== "worktree");
  const indexHash = createHash("sha256");
  if (index) await readRaw(indexPath, index, maxIndexBytes, (bytes) => indexHash.update(bytes));
  const indexDigest = indexHash.digest("hex");
  const configPath = join(admin, "config");
  const config = await physical(configPath, "file", checked);
  if (!config) throw unsafe();
  const configHash = createHash("sha256");
  await readRaw(configPath, config, 128 * 1024, (bytes) => configHash.update(bytes));
  const base = [ref, head, indexDigest, configHash.digest("hex")];
  if (action.kind === "stage" || action.kind === "stage-tracked" || action.kind === "commit") {
    // Git can create loose objects in any existing fan-out directory. Reject directory
    // redirections before invoking a command that may write an object.
    const shards = new Set<string>();
    let count = 0;
    for await (const child of await opendir(join(admin, "objects"))) {
      if (++count > 260) throw unsafe();
      if (/^[0-9a-f]{2}$/i.test(child.name)) {
        await physical(join(admin, "objects", child.name), "dir", shards);
        if (shards.size === 16) {
          await excludeWindowsReparse(shards);
          shards.clear();
        }
      }
    }
    await excludeWindowsReparse(shards);
  }

  async function assertHead() {
    if (
      (await git(["symbolic-ref", "--quiet", "HEAD"], 512, true)).trimEnd() !== ref ||
      (await git(["rev-parse", "--verify", "HEAD^{commit}"], 128, true)).trimEnd() !== head
    )
      throw unsafe();
  }

  async function withIndexLock<T>(
    assertOwner: () => void,
    write: (
      lock: Awaited<ReturnType<typeof open>>,
      snapshot: Buffer,
      publish: () => Promise<void>,
    ) => Promise<T>,
  ) {
    assertOwner();
    const lockPath = `${indexPath}.lock`;
    const lock = await open(lockPath, "wx");
    let published = false;
    try {
      const current = await physical(indexPath, "file", new Set());
      if (!current) throw unsafe();
      const snapshot = await readBytes(indexPath, current, maxIndexBytes);
      if (digest(snapshot) !== indexDigest) throw unsafe();
      await assertHead();
      return await write(lock, snapshot, async () => {
        await lock.close();
        assertOwner();
        await rename(lockPath, indexPath);
        published = true;
      });
    } finally {
      await lock.close().catch(() => {});
      if (!published) await unlink(lockPath).catch(() => {});
    }
  }

  async function workingFile(path: string) {
    if (!simplePath(path)) throw unsafe();
    const paths = new Set<string>();
    let target = root;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      target = join(target, part);
      await physical(target, "dir", paths);
    }
    target = join(target, parts.at(-1)!);
    const file = await physical(target, "file", paths);
    if (!file) throw unsafe();
    await excludeWindowsReparse(paths);
    return { target, file, bytes: await readBytes(target, file, maxFileBytes) };
  }

  async function trackedEdit(path: string, preview?: string) {
    const { target, file, bytes } = await workingFile(path);
    const entry = await git(["ls-files", "--stage", "-z", "--", path], 8192, true);
    const indexed = /^(100(?:644|755)) ([0-9a-f]+) 0\t([^\0]+)\0$/.exec(entry);
    if (!indexed || indexed[3] !== path || !oid.test(indexed[2]) || bytes.includes(0))
      throw unsafe();
    utf8.decode(bytes);
    const diff = await readGitDiff(root, { group: "unstaged", path });
    if (
      diff.truncated ||
      !diff.text ||
      diff.text.length > 65_536 ||
      (preview !== undefined && diff.text !== preview) ||
      !/^@@ /m.test(diff.text) ||
      /^old mode /m.test(diff.text)
    )
      throw unsafe();
    const expectedBlob = (
      await git(["hash-object", `--path=${path}`, "--stdin"], 128, false, { stdin: bytes })
    ).trimEnd();
    if (!oid.test(expectedBlob) || expectedBlob === indexed[2]) throw unsafe();
    if (!(await readBytes(target, file, maxFileBytes)).equals(bytes)) throw unsafe();
    return {
      path,
      target,
      file,
      bytes,
      mode: indexed[1],
      indexedBlob: indexed[2],
      expectedBlob,
      state: [entry, diff.text, expectedBlob, digest(bytes), file.mode.toString()],
    };
  }

  if (action.kind === "stage" || action.kind === "stage-tracked" || action.kind === "restore") {
    if (!index) throw unsafe();
    const bulk = action.kind === "stage-tracked";
    let edits: Awaited<ReturnType<typeof trackedEdit>>[];
    if (bulk) {
      const status = await readGitStatus(root);
      const paths = status.entries
        .filter((entry) => entry.group === "unstaged" && entry.status === "M")
        .map((entry) => entry.path)
        .sort();
      if (status.truncated || paths.length > 24) throw unsafe();
      edits = [];
      for (const path of paths) {
        try {
          edits.push(await trackedEdit(path));
        } catch {
          // Only fully validated tracked text changes are included in the consent list.
        }
      }
      if (!edits.length || edits.length > 12) throw unsafe();
    } else {
      if (typeof action.preview !== "string" || !action.preview || action.preview.length > 65_536)
        throw unsafe();
      edits = [await trackedEdit(action.path, action.preview)];
    }
    const state = JSON.stringify([...base, edits.map((edit) => edit.state)]);
    const listing = `${branch}\n${edits.map((edit) => edit.path).join("\n")}`;
    if (root.length + listing.length > 950) throw unsafe();

    async function assertFiles() {
      for (const edit of edits) {
        const current = await workingFile(edit.path);
        if (
          current.file.dev !== edit.file.dev ||
          current.file.ino !== edit.file.ino ||
          current.file.mode !== edit.file.mode ||
          !current.bytes.equals(edit.bytes)
        )
          throw unsafe();
      }
    }

    if (action.kind === "restore") {
      const [edit] = edits;
      const result = await runGit(
        repo.file,
        [...repo.args, "cat-file", "--filters", `--path=${edit.path}`, edit.indexedBlob],
        maxFileBytes,
      );
      if (result.truncated || result.bytes.includes(0)) throw unsafe();
      utf8.decode(result.bytes);
      return {
        state: JSON.stringify([state, digest(result.bytes)]),
        title: "还原未暂存的编辑？",
        details: `将丢弃此文件的未暂存编辑，恢复到索引中的版本。\n${listing}`,
        write: (assertOwner: () => void): Promise<GitBoundedMutationResult> =>
          withIndexLock(assertOwner, async () => {
            const temporary = join(dirname(edit.target), `.codexbun-restore-${randomUUID()}`);
            const fd = await open(temporary, "wx", Number(edit.file.mode & 0o777n));
            let restored = false;
            try {
              await fd.writeFile(result.bytes);
              await fd.chmod(Number(edit.file.mode & 0o777n));
              await fd.sync();
              await fd.close();
              await assertHead();
              await assertFiles();
              assertOwner();
              await rename(temporary, edit.target);
              restored = true;
              return { outcome: "restored" };
            } finally {
              await fd.close().catch(() => {});
              if (!restored) await unlink(temporary).catch(() => {});
            }
          }),
      };
    }

    return {
      state,
      title: bulk ? `暂存 ${edits.length} 个文本文件` : "暂存文件",
      details: listing,
      write: (assertOwner: () => void): Promise<GitBoundedMutationResult> =>
        withIndexLock(assertOwner, async (lock, snapshot, publish) => {
          const name = `${indexPath}.codexbun-${randomUUID()}`;
          const scratch = await open(name, "wx");
          try {
            await scratch.writeFile(snapshot);
            await scratch.close();
            for (const edit of edits) {
              const blob = (
                await git(["hash-object", "-w", `--path=${edit.path}`, "--stdin"], 128, false, {
                  stdin: edit.bytes,
                })
              ).trimEnd();
              if (blob !== edit.expectedBlob) throw unsafe();
              await git(
                ["update-index", "--cacheinfo", `${edit.mode},${blob},${edit.path}`],
                8192,
                true,
                { isolatedIndex: name },
              );
            }
            const updated = await physical(name, "file", new Set());
            if (!updated) throw unsafe();
            await lock.writeFile(await readBytes(name, updated, maxIndexBytes));
            await lock.sync();
            await assertHead();
            await assertFiles();
            await publish();
            return bulk
              ? { outcome: "staged-tracked", count: edits.length }
              : { outcome: "staged" };
          } finally {
            await scratch.close().catch(() => {});
            await unlink(name).catch(() => {});
          }
        }),
    };
  }

  if (action.kind === "commit") {
    if (
      !label(action.message, 100) ||
      action.message !== action.message.trim() ||
      !Array.isArray(action.paths) ||
      !action.paths.length ||
      action.paths.length > 12 ||
      !action.paths.every(simplePath) ||
      action.paths.join("\n").length > 420
    )
      throw unsafe();
    await excludeWindowsReparse(checked);
    if (await git(["ls-files", "--unmerged", "-z"], 8192, true)) throw unsafe();
    const raw = await git(
      [
        "diff",
        "--cached",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "-z",
        head,
        "--",
      ],
      16384,
      true,
    );
    const fields = raw.split("\0");
    if (fields.pop() !== "" || fields.length !== action.paths.length * 2) throw unsafe();
    const paths: string[] = [];
    for (let i = 0; i < fields.length; i += 2) {
      if (
        !/^:(?:100644|100755|000000) (?:100644|100755|000000) [0-9a-f]+ [0-9a-f]+ [AMD]$/.test(
          fields[i],
        ) ||
        !simplePath(fields[i + 1])
      )
        throw unsafe();
      paths.push(fields[i + 1]);
    }
    if (JSON.stringify(paths.sort()) !== JSON.stringify([...action.paths].sort())) throw unsafe();
    return {
      state: JSON.stringify([...base, raw]),
      title: "提交暂存内容",
      details: `${branch}\n${action.message}\n\n${paths.join("\n")}`,
      async write(assertOwner: () => void): Promise<GitBoundedMutationResult> {
        assertOwner();
        // write-tree can update index cache metadata. Compare exact staged objects afterwards,
        // not filesystem timestamps; commit-tree uses the immutable tree and update-ref uses CAS.
        const tree = (await git(["write-tree"], 128, true)).trimEnd();
        if (!oid.test(tree)) throw unsafe();
        const actual = await git(
          [
            "diff-tree",
            "-r",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "--no-commit-id",
            "-z",
            head,
            tree,
            "--",
          ],
          16384,
          true,
        );
        if (actual !== raw) throw unsafe();
        const commit = (
          await git(["commit-tree", tree, "-p", head, "-m", action.message], 128, true)
        ).trimEnd();
        if (!oid.test(commit)) throw unsafe();
        if ((await git(["symbolic-ref", "--quiet", "HEAD"], 512, true)).trimEnd() !== ref)
          throw unsafe();
        assertOwner();
        await git(["update-ref", "--no-deref", ref, commit, head], 8192, true);
        return { outcome: "committed" };
      },
    };
  }

  if (
    action.kind !== "worktree" ||
    typeof action.name !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,31}$/.test(action.name)
  )
    throw unsafe();
  const selected = await resolveWorktreeParent?.();
  const parent = selected ? selected.path : dirname(root);
  const identity = await worktreeParentIdentity(parent, root, !!selected);
  if (selected && selected.identity !== identity) throw unsafe();
  const path = join(parent, `${basename(root)}-worktree-${action.name}`);
  if (!label(path, 460) || (await exists(path))) throw unsafe();
  const tree = (await git(["ls-tree", "-rlz", head], 128 * 1024, true)).split("\0");
  if (tree.pop() !== "" || tree.length > 512) throw unsafe();
  let total = 0;
  const names = new Map<string, string>();
  for (const row of tree) {
    const match = /^100(?:644|755) blob [0-9a-f]+ +([0-9]+)\t(.+)$/.exec(row);
    if (!match || !simplePath(match[2]) || Number(match[1]) > 1024 * 1024) throw unsafe();
    total += Number(match[1]);
    const name = match[2];
    const key = name.toLowerCase();
    if (names.has(key)) throw unsafe();
    names.set(key, name);
  }
  const directories = new Map<string, string>();
  for (const name of names.values()) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      const key = dir.toLowerCase();
      if (names.has(key) || (directories.has(key) && directories.get(key) !== dir)) throw unsafe();
      directories.set(key, dir);
    }
  }
  if (total > 16 * 1024 * 1024) throw unsafe();
  return {
    state: JSON.stringify([...base, repositoryIdentity, path, identity, selected?.revision]),
    title: worktreeBase ? "创建分离工作树并打开新聊天" : "创建分离工作树",
    details: `${branch} @ ${head}\n${path}${worktreeBase ? "\n仅检出本地提交。" : ""}`,
    async write(assertOwner: () => void): Promise<GitBoundedMutationResult> {
      assertOwner();
      return withWorktreeDirectories(parent, async (hold) => {
        if ((await worktreeParentIdentity(parent, root, !!selected)) !== identity) throw unsafe();
        assertOwner();
        // Reserve the exact destination; never overwrite or recursively clean an existing path.
        await mkdir(path);
        hold(path);
        const paths = new Set<string>();
        const reserved = await physical(path, "dir", paths);
        await excludeWindowsReparse(paths);
        const current = await lstat(path, { bigint: true });
        if (!reserved || current.dev !== reserved.dev || current.ino !== reserved.ino)
          throw unsafe();
        assertOwner();
        await git([
          "-c",
          "core.protectNTFS=true",
          "-c",
          "core.protectHFS=true",
          "worktree",
          "add",
          "--detach",
          "--",
          path,
          head,
        ]);
        return {
          outcome: "worktree-created",
          path,
          ...(action.steps?.environmentAction && { commit: head }),
        };
      });
    },
  };
}

export async function runBoundedGitMutation(
  root: string,
  action: GitBoundedMutation,
  assertOwner: () => void,
  confirm: (title: string, details: string) => Promise<boolean>,
  selectedWorktreeBase?: GitComparisonTip,
  resolveWorktreeParent?: ResolveWorktreeParent,
): Promise<GitBoundedMutationResult> {
  const release = reserveGitMutation(root);
  try {
    return await execute();
  } finally {
    release();
  }

  async function execute(): Promise<GitBoundedMutationResult> {
    // Copy renderer data before awaiting; native consent is the only authorization.
    const request = structuredClone(action);
    const worktreeBase = structuredClone(selectedWorktreeBase);
    assertOwner();
    let before: Awaited<ReturnType<typeof prepare>>;
    try {
      before = await prepare(root, request, worktreeBase, resolveWorktreeParent);
    } catch {
      throw unsafe();
    }
    assertOwner();
    if ((await confirm(before.title, before.details).catch(() => false)) !== true)
      return { outcome: "cancelled" };
    let after: Awaited<ReturnType<typeof prepare>>;
    try {
      after = await prepare(root, request, worktreeBase, resolveWorktreeParent);
    } catch {
      throw unsafe();
    }
    if (before.state !== after.state) throw unsafe();
    try {
      return await after.write(assertOwner);
    } catch {
      throw new Error("无法确认 Git 写入结果。请刷新并检查仓库及目标位置；不会自动重试。");
    }
  }
}
