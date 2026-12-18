import type { UsageIdentity } from "@shared/app/usageStats.ts";

// Both snapshots are engine-reported. Replace thread totals; never sum consecutive totals.
const fields = [
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
  "reasoningOutputTokens",
  "totalTokens",
] as const;
type Breakdown = Record<(typeof fields)[number], number>;
export type UsageObserver = (snapshot: {
  threadId: string;
  turnId: string;
  total: Breakdown;
  last: Breakdown;
  identity?: UsageIdentity;
}) => void | Promise<void>;

function breakdown(raw: unknown): Breakdown | undefined {
  if (!raw || typeof raw !== "object") return;
  const result = {} as Breakdown;
  for (const key of fields) {
    const entry = raw as Record<string, unknown>;
    const value = key === "cacheWriteInputTokens" && !(key in entry) ? 0 : entry[key];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) return;
    result[key] = value;
  }
  return result;
}

export function observeUsage(
  observer: UsageObserver,
  threadId: string,
  turnId: unknown,
  raw: unknown,
  identity?: UsageIdentity,
) {
  if (typeof turnId !== "string" || !turnId.trim() || !raw || typeof raw !== "object") return;
  const total = breakdown("total" in raw && raw.total);
  const last = breakdown("last" in raw && raw.last);
  if (!total || !last) return;
  // Telemetry failure must never interrupt dispatch.
  void Promise.resolve()
    .then(() => observer({ threadId, turnId, total, last, ...(identity && { identity }) }))
    .catch(() => {});
}
