import type { ContextCompactionEvent } from "@shared/conversation/conversation.ts";

export function readContextCompactionEvent(
  item: Record<string, unknown> | undefined,
  threadId: string,
  turnId: string,
  method?: "item/started" | "item/completed",
): ContextCompactionEvent | undefined {
  if (item?.type !== "contextCompaction" || typeof item.id !== "string" || !item.id.trim()) return;
  const completedAt = item.completedAtMs;
  const completedInHistory =
    typeof completedAt === "number" && Number.isSafeInteger(completedAt) && completedAt > 0;
  const status =
    method === "item/started"
      ? "running"
      : method === "item/completed" || completedInHistory
        ? "completed"
        : "unknown";
  return { type: "contextCompaction", threadId, turnId, itemId: item.id, status };
}
