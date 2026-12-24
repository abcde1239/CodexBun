import { comparisonReader } from "./comparisonReader.ts";
import { fileURLToPath } from "node:url";
import { GitProcessStoppedError, GitReadError } from "./process.ts";
import { readGitDiff, readGitStatus } from "./worktree.ts";
import type {
  WorktreeRequest,
  WorktreeReply,
  ComparisonQuery,
  ComparisonResults,
} from "./worktreeProtocol.ts";

const failed = () => new GitReadError("Unable to read this Git worktree.");
function startWorker() {
  const entry = import.meta.url.endsWith("/worktreeReader.ts")
    ? "./worktree.worker.ts"
    : "../git-worktree.js";
  return new Worker(fileURLToPath(new URL(entry, import.meta.url)), { name: "git-worktree" });
}

// One lazy reader per window. Only the host owns project identity, approvals and tickets.
export function createWorktreeReader(
  start = process.platform === "win32" && typeof Bun !== "undefined" ? startWorker : undefined,
) {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  const pending = new Map<number, (reply?: WorktreeReply) => void>();
  function retire(current: Worker) {
    if (worker !== current) return;
    worker = undefined;
    clearTimeout(idle);
    for (const finish of pending.values()) finish();
    current.terminate();
  }
  function dispatch(request: WorktreeRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    clearTimeout(idle);
    if (!worker) {
      if (!start) throw failed();
      const current = start();
      worker = current;
      current.addEventListener("message", ({ data }: MessageEvent<WorktreeReply>) => {
        if (worker === current) pending.get(data.id)?.(data);
      });
      current.addEventListener("error", (event) => {
        event.preventDefault();
        retire(current);
      });
      current.addEventListener("messageerror", () => retire(current));
      current.addEventListener("close", () => retire(current));
    }
    const current = worker;
    const windowSignal = lifetime.signal;
    return new Promise<WorktreeReply>((resolve, reject) => {
      const abort = () => {
        try {
          current.postMessage({ id: request.id, kind: "cancel" } satisfies WorktreeRequest);
        } catch {
          retire(current);
        }
      };
      pending.set(request.id, (reply) => {
        pending.delete(request.id);
        signal.removeEventListener("abort", abort);
        if (!pending.size && worker === current) {
          // A superseded preview usually has a replacement waiting to run.
          if (windowSignal.aborted) retire(current);
          else idle = setTimeout(() => retire(current), 5000);
        }
        if (reply?.kind === "stopped")
          reject(new GitProcessStoppedError(reply.reason, reply.termination));
        else if (!reply || signal.aborted) reject(failed());
        else if (reply.kind === "error") reject(new GitReadError(reply.message));
        else resolve(reply);
      });
      signal.addEventListener("abort", abort, { once: true });
      try {
        current.postMessage(request);
      } catch {
        pending.get(request.id)?.();
      }
    });
  }
  let lifetime = new AbortController();
  let generation = 0;
  let lastOwner: object | undefined;
  const localCompare = comparisonReader();
  function invalidateComparisons() {
    lastOwner = undefined;
  }
  async function compare<Q extends ComparisonQuery>(
    cwd: string,
    owner: object,
    query: Q,
  ): Promise<ComparisonResults[Q["kind"]]> {
    if (owner !== lastOwner) {
      lastOwner = owner;
      generation++;
    }
    const { signal } = lifetime;
    const reply = start
      ? await dispatch({ id: ++next, kind: "comparison", cwd, generation, query }, signal)
      : { kind: "comparison" as const, result: await localCompare(cwd, generation, query, signal) };
    signal.throwIfAborted();
    if (reply.kind !== "comparison" || reply.result.kind !== query.kind) throw failed();
    return reply.result.value as ComparisonResults[Q["kind"]];
  }
  return {
    compare,
    invalidateComparisons,
    cancel() {
      invalidateComparisons();
      lifetime.abort();
      lifetime = new AbortController();
      if (worker && !pending.size) retire(worker);
    },
    async status(cwd: string) {
      const { signal } = lifetime;
      if (!start) {
        const status = await readGitStatus(cwd, signal);
        signal.throwIfAborted();
        return status;
      }
      const reply = await dispatch({ id: ++next, kind: "status", cwd }, signal);
      signal.throwIfAborted();
      if (reply.kind !== "status") throw failed();
      return reply.status;
    },
    async diff(cwd, selection, ignoreWhitespace = false, offer, options) {
      const signal = options ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
      if (!start || !options || !offer) {
        let candidate: Parameters<NonNullable<typeof offer>>[0] | undefined;
        const diff = await readGitDiff(
          cwd,
          selection,
          ignoreWhitespace,
          offer
            ? (value) => {
                candidate = value;
              }
            : undefined,
          { signal, listedModification: options?.listedModification ?? false },
        );
        signal.throwIfAborted();
        if (candidate) offer?.(candidate);
        return diff;
      }
      const reply = await dispatch(
        {
          id: ++next,
          kind: "diff",
          cwd,
          selection: { path: selection?.path, group: selection?.group },
          ignoreWhitespace,
          listedModification: options.listedModification,
        },
        signal,
      );
      signal.throwIfAborted();
      if (reply.kind !== "diff") throw failed();
      if (reply.candidate) offer(reply.candidate);
      return reply.diff;
    },
  } satisfies {
    compare: typeof compare;
    invalidateComparisons: typeof invalidateComparisons;
    cancel: () => void;
    status: typeof readGitStatus;
    diff: typeof readGitDiff;
  };
}
