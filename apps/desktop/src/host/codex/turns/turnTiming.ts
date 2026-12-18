// App Server timing is optional. Do not estimate from timestamps or local clocks.
export function readTurnDurationMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function readTurnStartedAtMs(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8_640_000_000_000
    ? value * 1000
    : undefined;
}

// Older reconstructed history may label an unfinished row Completed by default.
export function hasRecordedCompletion(turn: unknown) {
  if (!turn || typeof turn !== "object") return false;
  return (
    ("durationMs" in turn && readTurnDurationMs(turn.durationMs) !== undefined) ||
    ("completedAt" in turn &&
      typeof turn.completedAt === "number" &&
      Number.isSafeInteger(turn.completedAt) &&
      turn.completedAt >= 0)
  );
}
