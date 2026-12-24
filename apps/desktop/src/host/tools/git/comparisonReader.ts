import { sharedProjectRead } from "../../platform/sharedProjectRead.ts";
import {
  readGitComparisonRefs,
  readGitComparisonHistory,
  readGitComparisonPatch,
  readGitComparisonStats,
  type ComparisonReads,
} from "./comparison.ts";
import type { ComparisonQuery, ComparisonReply, ComparisonResults } from "./worktreeProtocol.ts";

// Share immutable OID reads only after each caller has checked the live refs.
export function comparisonReader() {
  let current: { cwd: string; generation: number; reads: ComparisonReads } | undefined;
  function scope(cwd: string, generation: number) {
    if (current?.cwd === cwd && current.generation === generation) return current.reads;
    const history = sharedProjectRead<ComparisonResults["history"]>();
    const stats = sharedProjectRead<ComparisonResults["stats"]>();
    const reads: ComparisonReads = {
      history: (key, load) => history.run(reads, key, load),
      stats: (key, load) => stats.run(reads, key, load),
    };
    current = { cwd, generation, reads };
    return reads;
  }
  return async (
    cwd: string,
    generation: number,
    query: ComparisonQuery,
    signal: AbortSignal,
  ): Promise<ComparisonReply> => {
    const { kind } = query;
    const reads = scope(cwd, generation);
    switch (kind) {
      case "refs":
        return { kind, value: await readGitComparisonRefs(cwd, signal) };
      case "history":
        return { kind, value: await readGitComparisonHistory(cwd, query.tip, reads, signal) };
      case "stats":
        return { kind, value: await readGitComparisonStats(cwd, query.selection, reads, signal) };
      case "patch":
        return {
          kind,
          value: await readGitComparisonPatch(cwd, query.selection, query.path, reads, signal),
        };
    }
  };
}
