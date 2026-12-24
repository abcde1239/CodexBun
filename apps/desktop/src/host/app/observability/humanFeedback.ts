import { choice, fields, invalidInput, items, maxItems } from "./assessmentFields.ts";

// These are task-local human opinions, never evidence for execution or a gate.
// Report each dimension separately, without treating ordinal labels as numbers.
const dimensions = ["clarity", "usability", "visual", "maintainability"] as const;
const ratings = ["poor", "acceptable", "good", "abstain"] as const;
export function humanFeedback(value: unknown) {
  const seen = new Set<string>();
  const groups = new Map<(typeof dimensions)[number], Record<(typeof ratings)[number], number>>();
  for (const entry of items(value)) {
    const vote = fields(entry, ["dimension", "reviewer", "rating", "source"]);
    const dimension = choice(vote.dimension, dimensions);
    const rating = choice(vote.rating, ratings);
    const reviewer = vote.reviewer;
    if (
      vote.source !== "manual" ||
      typeof reviewer !== "number" ||
      !Number.isSafeInteger(reviewer) ||
      reviewer < 1 ||
      reviewer > maxItems
    )
      throw invalidInput();
    const key = `${dimension}:${reviewer}`;
    if (seen.has(key)) throw invalidInput();
    seen.add(key);
    const counts = groups.get(dimension) ?? { poor: 0, acceptable: 0, good: 0, abstain: 0 };
    counts[rating]++;
    groups.set(dimension, counts);
  }
  return dimensions.flatMap((dimension) => {
    const counts = groups.get(dimension);
    if (!counts) return [];
    const judged = counts.good + counts.acceptable + counts.poor;
    return [
      {
        dimension,
        source: "manual",
        counts,
        judged,
        disagreement:
          judged < 2 ? null : Math.max(counts.poor, counts.acceptable, counts.good) < judged,
      },
    ];
  });
}
