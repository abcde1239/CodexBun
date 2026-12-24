import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import type { ContextReference } from "../../../shared/resources/contextReference.ts";
import { checkFileParents, openReadRepo } from "../../tools/git/repository.ts";
import { runGit } from "../../tools/git/process.ts";
import { readGitDiff } from "../../tools/git/worktree.ts";

// Resolve locally. Only the pointer is shared. The change detector stays local.
export async function resolveContextReference(
  workspace: string,
  reference: ContextReference,
  owner: AbortSignal,
) {
  const { path, kind } = reference;
  const group = kind === "git-diff" ? reference.group : undefined;
  if (
    (kind !== "file" && (kind !== "git-diff" || (group !== "staged" && group !== "unstaged"))) ||
    typeof path !== "string" ||
    /[\\:\p{Cc}\p{Cf}]/u.test(path) ||
    /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ed25519)|[^/]+\.(?:pem|p12|pfx|key))$/i.test(
      path,
    ) ||
    path.split("/").some((part) => !part || /[. ]$/.test(part) || /^\.git$/i.test(part))
  )
    throw Error("Invalid local reference");
  async function snapshot() {
    owner.throwIfAborted();
    const root = await realpath(workspace);
    if (group === undefined) {
      await checkFileParents(root, path);
      const file = join(root, path);
      const stat = await lstat(file, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || relative(file, await realpath(file)))
        throw Error("Unavailable file");
      return {
        pointer: { root, path, kind },
        revision: `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}:${stat.size}`,
      };
    }
    const signal = AbortSignal.any([owner, AbortSignal.timeout(8000)]);
    const repo = await openReadRepo(root, signal);
    if (!repo) throw Error("Unavailable repository");
    const head = async () => {
      const value = await runGit(
        repo.file,
        [...repo.args, "rev-parse", "--verify", "HEAD"],
        128,
        false,
        { signal },
      );
      const oid = value.bytes.toString().trim();
      if (value.truncated || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid))
        throw Error("Unavailable HEAD");
      return oid;
    };
    const commit = await head();
    const diff = await readGitDiff(root, { group, path }, false, undefined, {
      signal,
      listedModification: false,
      strictUtf8: true,
    });
    if (diff.truncated || !diff.text.includes("\n@@ ") || commit !== (await head()))
      throw Error("Unavailable text diff");
    return {
      pointer: { root, path, kind, group, head: commit },
      revision: createHash("sha256").update(diff.text).digest("hex"),
    };
  }
  const before = await snapshot();
  return {
    ...before,
    async valid(this: void) {
      const after = await snapshot().catch(() => null);
      return (
        after !== null &&
        before.revision === after.revision &&
        JSON.stringify(before.pointer) === JSON.stringify(after.pointer)
      );
    },
  };
}
