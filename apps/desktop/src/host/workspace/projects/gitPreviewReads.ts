import type { GitWorktreeStatus, GitWorktreeDiff } from "@shared/git/gitWorktree.ts";

// One visible worktree patch per window. Drain the old read before starting
// another so rapid clicks cannot exhaust the shared project read budget.
export function gitPreviewReads() {
  let listed: { owner: object; paths: Set<string>; at: number } | undefined;
  let active: AbortController | undefined;
  let draining: Promise<void> | undefined;
  let revision = 0;
  let listRevision = 0;
  function invalidateList() {
    listed = undefined;
    return ++listRevision;
  }
  function cancel() {
    revision++;
    active?.abort();
  }
  return {
    cancel,
    invalidateList,
    remember(owner: object, status: GitWorktreeStatus, snapshot: number) {
      if (snapshot !== listRevision) return;
      listed =
        status.truncated || !status.isRepository
          ? undefined
          : {
              owner,
              at: performance.now(),
              paths: new Set(
                status.entries
                  .filter((e) => e.group === "unstaged" && e.status === "M")
                  .map((e) => e.path),
              ),
            };
    },
    async run(
      owner: object,
      path: string,
      load: (signal: AbortSignal, listedModification: boolean) => Promise<GitWorktreeDiff>,
    ) {
      const request = ++revision;
      active?.abort();
      if (draining) await draining;
      if (request !== revision) throw new Error("Git preview superseded.");
      const controller = new AbortController();
      active = controller;
      const known =
        listed?.owner === owner && performance.now() - listed.at < 5000 && listed.paths.has(path);
      try {
        const result = load(controller.signal, known);
        draining = result.then(
          () => {},
          () => {},
        );
        const diff = await result;
        controller.signal.throwIfAborted();
        return diff;
      } finally {
        if (active === controller) {
          active = undefined;
          draining = undefined;
        }
      }
    },
  };
}
