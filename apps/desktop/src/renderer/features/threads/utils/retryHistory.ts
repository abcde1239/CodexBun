import type { TurnConnection } from "@shared/conversation/conversation";

export type RetryHistory = { total: number; reasons: { detail: string; count: number }[] };

// Only retain the host's redacted retry summaries, never provider response bodies.
export function recordRetry(
  history: RetryHistory | undefined,
  connection: TurnConnection,
  previous?: TurnConnection,
) {
  if (
    !connection.label.startsWith("正在重新连接") ||
    (previous?.label === connection.label &&
      previous.detail === connection.detail &&
      /\d+\/\d+$/.test(connection.label))
  )
    return history;
  const reasons = history?.reasons ?? [];
  const last = reasons.at(-1);
  const same = last?.detail === connection.detail;
  return {
    total: (history?.total ?? 0) + 1,
    reasons: [
      ...reasons.slice(same ? -8 : -7, same ? -1 : undefined),
      { detail: connection.detail, count: same ? last.count + 1 : 1 },
    ],
  };
}
