import {
  childTaskReviewBatches,
  type ChildTask,
  type ChildTaskReview,
  type ChildTasksSnapshot,
} from "@shared/conversation/childThreadStatus.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";

type Candidate = { childId: string; paths: ReadonlySet<string> };
type ParentPaths = ReadonlyMap<string, ReadonlySet<string>>;
type EffectReaders = {
  readChildEffectEvidence: (
    task: ChildTask,
  ) => { parentThreadId: string; paths: ReadonlySet<string> } | undefined;
  readParentEffectEvidence: (
    batch: readonly ChildTask[],
  ) => { parentThreadId: string; pathsByTurn: ParentPaths } | undefined;
};

function validReview(review: ChildTaskReview | undefined): review is ChildTaskReview {
  return (
    !!review &&
    (isCodexThreadId(review.id) ||
      (typeof review.id === "string" && /^[a-f0-9]{32}$/u.test(review.id))) &&
    Number.isInteger(review.count) &&
    review.count >= 1 &&
    review.count <= childTaskReviewBatches &&
    Number.isInteger(review.index) &&
    review.index >= 0 &&
    review.index < review.count
  );
}

function compare(
  children: readonly Candidate[],
  parent?: ParentPaths,
): NonNullable<ChildTasksSnapshot["overlaps"]> {
  // sendInput can give a child further work after its initial spawn. Compare the
  // observed thread histories, never attribute a child write to the spawn turn.
  const parentPaths = new Set<string>();
  for (const paths of parent?.values() ?? []) for (const path of paths) parentPaths.add(path);
  const byPath = new Map<string, number>();
  for (const child of children)
    for (const path of child.paths) byPath.set(path, (byPath.get(path) ?? 0) + 1);
  return children.flatMap((child) => {
    let paths = 0;
    for (const path of child.paths)
      if (parentPaths.has(path) || (byPath.get(path) ?? 0) > 1) paths++;
    return paths ? [{ childId: child.childId, paths }] : [];
  });
}

type PendingReview = {
  id: string;
  next: number;
  count: number;
  scope: string;
  generation: string;
  expires: number;
  candidates: Map<string, Candidate>;
  parentPathsByTurn: Map<string, Set<string>>;
};

/** One consume-once, bounded in-flight review per resource gateway; never a polling or authorization cache. */
export function createChildTaskReview({
  readChildEffectEvidence,
  readParentEffectEvidence,
}: EffectReaders) {
  let pending: PendingReview | undefined;
  let current: object | undefined;
  return function begin(workspacePath: string, parentThreadId: string, review?: ChildTaskReview) {
    const scope = JSON.stringify([workspacePath, parentThreadId]);
    const batchReview = validReview(review) ? review : undefined;
    // A final batch must not publish separately from the earlier snapshots. Null
    // means invalidated; a completed review with no overlaps returns an empty array.
    const final =
      batchReview && batchReview.count > 1 && batchReview.index + 1 === batchReview.count;
    const token = {};
    current = token;
    const previous = pending;
    pending = undefined;
    return (
      generation: string,
      batch: readonly ChildTask[],
      visible: (childId: string) => boolean,
    ): ChildTasksSnapshot["overlaps"] | null => {
      if (current !== token) return final ? null : undefined;
      current = undefined;
      if (review !== undefined && !batchReview) return;
      const candidates: Candidate[] = [];
      for (const task of batch) {
        if (!visible(task.id)) continue;
        const evidence = readChildEffectEvidence(task);
        if (evidence?.parentThreadId === parentThreadId)
          candidates.push({ childId: task.id, paths: evidence.paths });
      }
      const parentRead = readParentEffectEvidence(batch);
      const parent =
        parentRead?.parentThreadId === parentThreadId ? parentRead.pathsByTurn : undefined;
      if (!batchReview) return compare(candidates, parent);
      const { id, index, count } = batchReview;
      const now = performance.now();
      let entry: PendingReview;
      if (index === 0) {
        entry = {
          id,
          next: 0,
          count,
          scope,
          generation,
          expires: now + 45_000,
          candidates: new Map(),
          parentPathsByTurn: new Map(),
        };
      } else {
        if (
          !previous ||
          previous.expires < now ||
          previous.id !== id ||
          previous.next !== index ||
          previous.count !== count ||
          previous.scope !== scope ||
          previous.generation !== generation
        )
          return final ? null : undefined;
        entry = previous;
      }
      for (const candidate of candidates) entry.candidates.set(candidate.childId, candidate);
      // A later batch may see a parent write even when its children have no writes.
      for (const [turnId, paths] of parent ?? []) {
        let collected = entry.parentPathsByTurn.get(turnId);
        if (!collected) entry.parentPathsByTurn.set(turnId, (collected = new Set()));
        for (const path of paths) collected.add(path);
      }
      if (index + 1 === count)
        return compare(
          [...entry.candidates.values()].filter(({ childId }) => visible(childId)),
          entry.parentPathsByTurn,
        );
      entry.next = index + 1;
      pending = entry;
    };
  };
}
