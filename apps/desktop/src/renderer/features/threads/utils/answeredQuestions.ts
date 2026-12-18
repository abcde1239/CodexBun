import type { AnsweredQuestion } from "@shared/conversation/conversation";

export function mergeAnsweredQuestions(
  previous: AnsweredQuestion[] | undefined,
  incoming: readonly AnsweredQuestion[] | undefined,
): AnsweredQuestion[] | undefined {
  if (!incoming?.length) return previous;
  const byItem = new Map(previous?.map((item) => [item.itemId, item]));
  for (const item of incoming) {
    if (item.questions.length) byItem.set(item.itemId, item);
  }
  return byItem.size ? [...byItem.values()] : undefined;
}
