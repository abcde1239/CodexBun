import { comparisonReader } from "./comparisonReader.ts";
import { readGitDiff, readGitStatus } from "./worktree.ts";
import { GitProcessStoppedError, GitReadError } from "./process.ts";
import type { GitUnstageCandidate } from "./unstage.ts";
import type { WorktreeRequest, WorktreeReply } from "./worktreeProtocol.ts";

const compare = comparisonReader();
const running = new Map<number, AbortController>();
async function read(
  request: Exclude<WorktreeRequest, { kind: "cancel" }>,
  signal: AbortSignal,
): Promise<WorktreeReply> {
  const { id, cwd } = request;
  if (request.kind === "comparison")
    return {
      id,
      kind: "comparison",
      result: await compare(cwd, request.generation, request.query, signal),
    };
  if (request.kind === "status")
    return { id, kind: "status", status: await readGitStatus(cwd, signal) };
  let candidate: GitUnstageCandidate | undefined;
  const diff = await readGitDiff(
    cwd,
    request.selection,
    request.ignoreWhitespace,
    (value) => {
      candidate = value;
    },
    { signal, listedModification: request.listedModification },
  );
  return { id, kind: "diff", diff, candidate };
}
self.onmessage = async ({ data }: MessageEvent<WorktreeRequest>) => {
  const { id } = data;
  if (data.kind === "cancel") {
    running.get(id)?.abort();
    return;
  }
  const controller = new AbortController();
  running.set(id, controller);
  try {
    self.postMessage(await read(data, controller.signal));
  } catch (error) {
    // A failed HEAD read must not leave its sibling status scan running.
    if (data.kind === "status") controller.abort();
    if (error instanceof GitProcessStoppedError) {
      self.postMessage({
        id,
        kind: "stopped",
        reason: error.reason,
        termination: error.termination,
      } satisfies WorktreeReply);
      return;
    }
    self.postMessage({
      id,
      kind: "error",
      message: error instanceof GitReadError ? error.message : "Unable to read this Git worktree.",
    } satisfies WorktreeReply);
  } finally {
    running.delete(id);
  }
};
