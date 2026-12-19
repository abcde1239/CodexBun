import type { CheckResult } from "@codexbun/mobile-protocol/checks";

export type CheckRef = { threadId: string; turnId: string; itemId: string };
export type ProjectCheckEvidence = CheckResult &
  CheckRef & {
    // Live desktop-only scope coordinate. Never serialize this in a paired row.
    workspaceRoot?: string;
  };

export function checkScopeContainsChange(
  check: ProjectCheckEvidence,
  change: {
    path: string;
    diff: string;
    operation: "add" | "update" | "delete";
    movePath?: string | null;
  },
) {
  const root = check.workspaceRoot;
  if (!root || !check.scope || (check.outcome !== "passed" && check.outcome !== "failed"))
    return false;
  if (change.operation === "update" && !change.diff && !change.movePath) return false;
  const windows = /^[a-z]:[\\/]/i.test(root);
  const slashes = (path: string) => (windows ? path.replaceAll("\\", "/") : path);
  const prefix = slashes(root).replace(/\/$/, "") + "/";
  return [change.path, change.movePath].some((path) => {
    if (!path) return false;
    const absolute = slashes(path);
    const file = absolute.startsWith(prefix) ? absolute.slice(prefix.length) : undefined;
    return file !== undefined && check.scope!.includes(file);
  });
}

export function sameCheckRef(left: CheckRef, right: CheckRef) {
  return (
    left.threadId === right.threadId && left.turnId === right.turnId && left.itemId === right.itemId
  );
}

export function projectCheckEvidence(
  check: ProjectCheckEvidence | undefined,
  options: {
    interrupted?: boolean;
    changedAfter?: boolean;
  } = {},
): ProjectCheckEvidence | undefined {
  if (!check) return;
  const outcome = options.interrupted && check.outcome === "unknown" ? "cancelled" : check.outcome;
  const freshness = options.changedAfter ? "changedAfter" : check.freshness;
  return outcome === check.outcome && freshness === check.freshness
    ? check
    : { ...check, outcome, freshness };
}
