// A check is optional evidence attached to an existing command, not another activity.
export type CheckOutcome = "passed" | "failed" | "declined" | "cancelled" | "notRun" | "unknown";
export type CheckCounts = { passed: number; failed: number; skipped: number };
export type CheckResult = {
  id: string;
  label: string;
  outcome: CheckOutcome;
  freshness: "unknown" | "changedAfter";
  scope?: readonly string[];
  counts?: CheckCounts;
};
export type MobileProjectCheck = CheckResult & { rowId: string };
export const mobileCheckChangeLimit = 64;
export function isMobileCheckRowId(id: unknown): id is string {
  return typeof id === "string" && /^[a-f0-9]{24}$/.test(id);
}
export const checkLimits = { id: 48, label: 96, scope: 12, path: 160, cases: 1_000_000 } as const;

export function checkText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= limit &&
    value.trim() === value &&
    value.length > 0 &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

export function isCheckCounts(value: unknown): value is CheckCounts {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const counts = value as Partial<CheckCounts>;
  return (
    Object.keys(counts).length === 3 &&
    [counts.passed, counts.failed, counts.skipped].every(
      (count) =>
        typeof count === "number" &&
        Number.isSafeInteger(count) &&
        count >= 0 &&
        count <= checkLimits.cases,
    )
  );
}

type CheckCommand = { status?: string; exitCode?: number | null; final?: boolean };

export function checkMatchesCommand(check: CheckResult, command: CheckCommand): boolean {
  if (check.outcome === "unknown") return true;
  if (check.outcome === "cancelled") return command.final !== true;
  if (command.final === false || command.status === "inProgress") return false;
  switch (check.outcome) {
    case "passed":
      return command.status === "completed" && command.exitCode === 0 && !check.counts?.failed;
    case "failed":
      return (
        command.status === "failed" ||
        (command.status === "completed" &&
          Number.isInteger(command.exitCode) &&
          command.exitCode !== 0)
      );
    case "declined":
      return command.status === "declined";
    case "notRun":
      return command.status === "failed" && command.exitCode === -1;
  }
}

export function isMobileProjectCheck(value: unknown, rowId: string): value is MobileProjectCheck {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const {
    id,
    label,
    outcome,
    freshness,
    scope,
    counts,
    rowId: anchor,
  } = value as Partial<MobileProjectCheck>;
  return (
    isMobileCheckRowId(rowId) &&
    anchor === rowId &&
    checkText(id, checkLimits.id) &&
    /^[a-zA-Z0-9_-]+$/.test(id) &&
    checkText(label, checkLimits.label) &&
    (outcome === "passed" ||
      outcome === "failed" ||
      outcome === "declined" ||
      outcome === "cancelled" ||
      outcome === "notRun" ||
      outcome === "unknown") &&
    (freshness === "unknown" || freshness === "changedAfter") &&
    (scope === undefined ||
      (Array.isArray(scope) &&
        scope.length > 0 &&
        scope.length <= checkLimits.scope &&
        scope.every((path: unknown) => checkText(path, checkLimits.path)))) &&
    (counts === undefined ||
      (scope !== undefined &&
        isCheckCounts(counts) &&
        ((outcome === "passed" && counts.failed === 0) || outcome === "failed")))
  );
}

// Keep wire validation compatible with legacy progress; degrade only optional check evidence.
export function mobileCheckForDisplay(
  command: CheckCommand & { id?: string; check?: unknown },
): MobileProjectCheck | undefined {
  const { id, check } = command;
  if (!id || !isMobileProjectCheck(check, id) || !checkMatchesCommand(check, command)) return;
  if (check.outcome !== "passed" || check.counts?.passed !== 0) return check;
  const { counts: _counts, ...evidence } = check;
  return { ...evidence, outcome: "unknown" };
}
