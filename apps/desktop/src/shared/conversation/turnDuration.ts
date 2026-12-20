// App Server timing is optional. Do not estimate from timestamps or local clocks.
export function readTurnDurationMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
