import { dirname, relative } from "node:path";
import { runBoundedGitMutation } from "../../tools/git/boundedMutation.ts";
import { runGit } from "../../tools/git/process.ts";
import { openRepo } from "../../tools/git/repository.ts";
import { worktreeParentIdentity } from "../../tools/git/worktreeParent.ts";
import { captureWorktreeIdentity } from "../../tools/git/worktreeSnapshot.ts";

export const unsafeTask = () =>
  new Error("Isolated task identity, file state or local capability could not be verified.");
export type TaskCheckout = { source: string; worktree: string; identity: string; head: string };
type Repo = NonNullable<Awaited<ReturnType<typeof openRepo>>>;

export async function checkoutGit(repo: Repo, args: string[], limit: number) {
  const result = await runGit(repo.file, [...repo.args, ...args], limit);
  if (result.truncated) throw unsafeTask();
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.bytes);
}

async function head(repo: Repo) {
  const hash = (await checkoutGit(repo, ["rev-parse", "--verify", "HEAD^{commit}"], 128)).trimEnd();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash)) throw unsafeTask();
  return hash;
}

export async function createTaskCheckout(source: string, parent: string): Promise<TaskCheckout> {
  const repo = await openRepo(source);
  if (!repo || repo.root !== source) throw unsafeTask();
  const ref = (await checkoutGit(repo, ["symbolic-ref", "--quiet", "HEAD"], 512)).trimEnd();
  if (!ref.startsWith("refs/heads/")) throw unsafeTask();
  const identity = await worktreeParentIdentity(parent, source);
  const base = await head(repo);
  const created = await runBoundedGitMutation(
    source,
    { kind: "worktree", name: "task", branch: ref.slice(11) },
    () => {},
    async () => true,
    { ref, oid: base },
    async () => ({ path: parent, identity, revision: identity }),
  );
  if (created.outcome !== "worktree-created" || relative(parent, dirname(created.path)) !== "")
    throw unsafeTask();
  const worktree = created.path;
  const checkout = {
    source,
    worktree,
    identity: await captureWorktreeIdentity(source, worktree),
    head: base,
  };
  await verifyTaskCheckout(checkout);
  return checkout;
}

export async function verifyTaskCheckout(checkout: TaskCheckout) {
  const { source, worktree, identity, head: base } = checkout;
  if ((await captureWorktreeIdentity(source, worktree)) !== identity) throw unsafeTask();
  const repo = await openRepo(worktree);
  if (!repo || repo.root !== worktree || (await head(repo)) !== base) throw unsafeTask();
  if ((await checkoutGit(repo, ["rev-parse", "--abbrev-ref", "HEAD"], 512)).trimEnd() !== "HEAD")
    throw unsafeTask();
  return repo;
}

export async function readTaskBaseline(repo: Repo, base: string, path: string, maxBytes: number) {
  const [tree, index] = await Promise.all([
    checkoutGit(repo, ["ls-tree", "-rz", base, "--", path], 2048),
    checkoutGit(repo, ["ls-files", "-v", "--stage", "-z", "--", path], 2048),
  ]);
  const match = /^100644 blob ((?:[a-f0-9]{40}|[a-f0-9]{64}))\t/.exec(tree);
  if (
    !match ||
    tree !== `100644 blob ${match[1]}\t${path}\0` ||
    index !== `H 100644 ${match[1]} 0\t${path}\0`
  )
    throw unsafeTask();
  const blob = await runGit(repo.file, [...repo.args, "cat-file", "blob", match[1]], maxBytes);
  if (blob.truncated) throw unsafeTask();
  return blob.bytes;
}
