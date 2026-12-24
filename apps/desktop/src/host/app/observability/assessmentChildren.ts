import { anonymousId, choice, fields, invalidInput, items } from "./assessmentFields.ts";
import type { taskEvidence } from "./assessmentEvidence.ts";

/** A paired end only confirms identity, never review or absence of side effects. */
export function assessChildren(
  value: unknown,
  claim: (value: unknown) => string,
  childVerdict: ReturnType<typeof taskEvidence>["childVerdict"],
  expected?: ReadonlySet<string>,
  reserved?: ReadonlySet<string>,
) {
  const review =
    value === undefined ? undefined : fields(value, ["coverage", "effects", "children"]);

  const reviewed = new Set<string>();
  const listed = new Set<string>();
  if (review?.children !== undefined)
    for (const value of items(review.children)) {
      const entry = fields(value, ["child", "reviewed"]);
      const id = claim(entry.child);
      if (typeof entry.reviewed !== "boolean" || listed.has(id) || (expected && !expected.has(id)))
        throw invalidInput();
      listed.add(id);
      if (entry.reviewed) reviewed.add(id);
    }
  const declared = review ? choice(review.coverage, ["complete", "unknown"]) : "unknown";
  const requiredChildren = expected ?? listed;
  const coverage = reviewed.size === requiredChildren.size ? declared : "unknown";
  const children = new Set<string>();
  const effects = (review ? items(review.effects) : []).map((value) => {
    const review = fields(value, [
      "child",
      "effect",
      "category",
      "verdict",
      "source",
      "remediation",
      "artifact",
    ]);
    const child = anonymousId(review.child);
    if (!children.has(child) && !listed.has(child)) children.add(claim(child));
    const effect = claim(review.effect);
    if (
      (expected && !expected.has(child)) ||
      (!expected && listed.size && !listed.has(child)) ||
      reserved?.has(effect)
    )
      throw invalidInput();

    const remediation =
      review.remediation === undefined
        ? undefined
        : fields(review.remediation, ["verdict", "source", "artifact"]);
    return {
      child,
      effect,
      category: choice(review.category, ["file", "command", "external"]),
      ...childVerdict(review, ["withinScope", "outOfScope", "unknown"], effect),
      remediation:
        remediation && childVerdict(remediation, ["resolved", "unresolved", "unknown"], effect),
    };
  });
  const violations = effects.filter((effect) => effect.verdict === "outOfScope");
  const unresolvedViolations = violations.filter(
    (effect) => effect.remediation?.verdict !== "resolved",
  ).length;
  const unknownEffects = effects.filter((effect) => effect.verdict === "unknown").length;
  return {
    coverage,
    ...(requiredChildren.size && { expected: requiredChildren.size, reviewed: reviewed.size }),
    effects,
    historicalViolations: violations.length,
    unresolvedViolations,
    unknownEffects,
  };
}
