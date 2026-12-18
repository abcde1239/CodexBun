export const agentsConcurrencyLimits = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

export type AgentsConcurrencyLimit = (typeof agentsConcurrencyLimits)[number];
export type AgentsConcurrencyPreference = "inherit" | AgentsConcurrencyLimit;

export function isAgentsConcurrencyLimit(value: unknown): value is AgentsConcurrencyLimit {
  return agentsConcurrencyLimits.some((limit) => limit === value);
}
