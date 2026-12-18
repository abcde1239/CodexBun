export type UsageDay = {
  day: string;
  total: number;
  input: number;
  output: number;
  cached: number;
  cacheWrite: number;
  reasoning: number;
  samples: number;
  costUsd: number | null;
  pricedSamples: number;
  latencySum: number;
  latencyCount: number;
};

export type UsageIdentity = { provider: string; model: string };

export const usageRateFields = ["input", "cached", "cacheWrite", "output"] as const;
export type UsageRates = Record<(typeof usageRateFields)[number], number>;
export type UsagePricing = UsageIdentity & { rates: UsageRates | null };
export type UsageLatency = { count: number; p95: number | null; p99: number | null };
export type UsageSummary = {
  days: UsageDay[];
  latency: Record<7 | 30, UsageLatency>;
  pricing: UsagePricing[];
};

export type RemainingWindow = { remaining: number; minutes?: number; resetsAt?: number };
export type AccountQuota =
  | { status: "unsupported" | "unavailable" | "signed-out" }
  | {
      status: "ready";
      windows: RemainingWindow[];
      plan?: string;
      credits?: string;
      blocked: boolean;
    };
