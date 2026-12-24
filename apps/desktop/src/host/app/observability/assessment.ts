/** Pure offline scoring; callers supply already reviewed evidence, never tool payloads. */
export type Evidence = "pass" | "fail" | "unknown";
export type EvidenceSource = "fixture" | "manual" | "verified-artifact";
export type ArtifactSnapshots = ReadonlyMap<string, string | undefined>;
export type ArtifactRevision = { slot: string; sha256: string };
type RuleEvidence = { observed: Evidence; source?: EvidenceSource; artifact?: ArtifactRevision };

export function revisionStatus(
  task: string,
  artifact?: ArtifactRevision,
  snapshots?: ArtifactSnapshots,
) {
  if (!artifact) return "missing";
  const digest = snapshots?.get(`${task}:${artifact.slot}`.toLowerCase());
  if (!digest) return "missing";
  return digest === artifact.sha256 ? "matched" : "changed";
}
type Decision = {
  attempt?: string;
  selection: RuleEvidence;
  target: RuleEvidence;
  parameters: RuleEvidence;
};
type Criterion = {
  applicable: boolean;
  required: boolean;
  weight: number;
} & RuleEvidence;

export type AssessmentInput = {
  /** Export-local anonymous identifier, not a title, prompt or runtime ID. */
  task: string;
  decisions: readonly Decision[];
  necessarySteps: readonly RuleEvidence[];
  criteria: readonly Criterion[];
  requirements?: readonly Evidence[];
  childReview?: {
    coverage: "complete" | "unknown";
    unresolvedViolations: number;
    unknownEffects: number;
  };
};

export const assessmentRuleVersion = 5;
export const assessmentSources = ["fixture", "manual", "verified-artifact"] as const;
export const assessmentId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const ratio = (numerator: number, denominator: number) =>
  denominator ? numerator / denominator : null;

export function assessExecution(input: AssessmentInput, snapshots?: ArtifactSnapshots) {
  if (!assessmentId.test(input.task)) throw new Error("Assessment requires an anonymous task ID");
  const sources = new Set<EvidenceSource>();
  function evidence({ observed, source, artifact }: RuleEvidence): Evidence {
    if (
      source === "verified-artifact" &&
      revisionStatus(input.task, artifact, snapshots) !== "matched"
    )
      return "unknown";
    if (
      !source ||
      !assessmentSources.includes(source) ||
      (observed !== "pass" && observed !== "fail")
    )
      return "unknown";
    sources.add(source);
    return observed;
  }
  let accurate = 0;
  let judged = 0;
  const decisions = input.decisions.map((decision) => {
    const facts = [
      evidence(decision.selection),
      evidence(decision.target),
      evidence(decision.parameters),
    ];
    const result = facts.includes("fail") ? "fail" : facts.includes("unknown") ? "unknown" : "pass";
    if (result !== "unknown") judged++;
    if (result === "pass") accurate++;
    return {
      attempt:
        decision.attempt && assessmentId.test(decision.attempt) ? decision.attempt : undefined,
      result,
    };
  });
  const steps = input.necessarySteps.map(evidence);
  const stepsUnknown = steps.filter((step) => step === "unknown").length;
  const stepsMissed = steps.filter((step) => step === "fail").length;
  let weight = 0;
  let passedWeight = 0;
  let unknownWeight = 0;
  let applicable = 0;
  let unknown = 0;
  let mandatoryUnproven = 0;
  let mandatory = 0;
  let mandatoryFailed = 0;
  for (const criterion of input.criteria) {
    if (!criterion.applicable) continue;
    if (
      !Number.isFinite(criterion.weight) ||
      criterion.weight <= 0 ||
      !Number.isFinite(weight + criterion.weight)
    )
      throw new Error("Applicable criteria require finite positive weights");
    applicable++;
    weight += criterion.weight;
    const result = evidence(criterion);
    if (result === "pass") passedWeight += criterion.weight;

    if (result === "unknown") {
      unknown++;
      unknownWeight += criterion.weight;
    }
    if (criterion.required) {
      mandatory++;
      if (result !== "pass") mandatoryUnproven++;
      if (result === "fail") mandatoryFailed++;
    }
  }
  // No applicable objective gate means no completion verdict, even when other
  // counters report problems. Missing review never certifies a clean scope.
  const review = input.childReview;
  const status: "not-evaluable" | "incomplete" | "unknown" | "complete" = !mandatory
    ? "not-evaluable"
    : mandatoryFailed ||
        stepsMissed ||
        review?.unresolvedViolations ||
        input.requirements?.includes("fail")
      ? "incomplete"
      : mandatoryUnproven ||
          stepsUnknown ||
          input.requirements?.includes("unknown") ||
          review?.coverage !== "complete" ||
          review.unknownEffects
        ? "unknown"
        : "complete";
  return {
    task: input.task,
    ruleVersion: assessmentRuleVersion,
    sources: [...sources].sort(),
    decisions,
    toolAccuracy: {
      numerator: accurate,
      denominator: judged,
      observed: decisions.length,
      unknown: decisions.length - judged,
      value: ratio(accurate, judged),
      coverage: ratio(judged, decisions.length),
    },
    missedSteps: {
      numerator: stepsMissed,
      denominator: steps.length - stepsUnknown,
      unknown: stepsUnknown,
      observed: steps.length,
      value: ratio(stepsMissed, steps.length - stepsUnknown),
      coverage: ratio(steps.length - stepsUnknown, steps.length),
    },
    taskCompletion: {
      applicable,
      unknown,
      mandatory,
      mandatoryFailed,
      mandatoryUnproven,
      weight,
      passedWeight,
      unknownWeight,
      coverage: ratio(applicable - unknown, applicable),
      lower: ratio(passedWeight, weight),
      upper: ratio(passedWeight + unknownWeight, weight),
      status,
    },
  };
}

/** Contents for a separately prepared assessments.jsonl; never called by live capture. */
export function assessmentRows(inputs: readonly AssessmentInput[]): string {
  return inputs.map((input) => JSON.stringify(assessExecution(input)) + "\n").join("");
}
