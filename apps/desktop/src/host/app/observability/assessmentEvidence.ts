import { anonymousId, choice, fields, invalidInput } from "./assessmentFields.ts";
import { assessmentSources, revisionStatus, type ArtifactSnapshots } from "./assessment.ts";

/** Decode only reviewed facts, never paths or human preferences. Counters are per reference. */
export function taskEvidence(task: string, snapshots?: ArtifactSnapshots) {
  const revisions = { matched: 0, changed: 0, missing: 0 };
  function revision(source: unknown, value: unknown, effect?: string) {
    if (source !== "verified-artifact") {
      if (value !== undefined) throw invalidInput();
      return;
    }
    if (value === undefined) {
      revisions.missing++;
      return;
    }
    const record = fields(value, ["slot", "sha256"]);
    const slot = anonymousId(record.slot);
    if (effect && slot !== effect) throw invalidInput();
    if (typeof record.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(record.sha256))
      throw invalidInput();
    const artifact = { slot, sha256: record.sha256.toLowerCase() };
    revisions[revisionStatus(task, artifact, snapshots)]++;
    return artifact;
  }
  function evidence({ observed, source, artifact }: Record<string, unknown>) {
    const verdict = choice(observed, ["pass", "fail", "unknown"]);
    const ref = revision(source, artifact);
    if (source === undefined && verdict === "unknown") return { observed: verdict };
    return { observed: verdict, source: choice(source, assessmentSources), artifact: ref };
  }
  function rule(value: unknown) {
    return evidence(fields(value, ["observed", "source", "artifact"]));
  }
  function childVerdict<T extends string>(
    record: Record<string, unknown>,
    allowed: readonly T[],
    effect: string,
  ) {
    const verdict = choice(record.verdict, allowed);
    const source = choice(record.source, assessmentSources);
    const artifact = revision(source, record.artifact, effect);
    return {
      source,
      verdict:
        source === "verified-artifact" && revisionStatus(task, artifact, snapshots) !== "matched"
          ? ("unknown" as const)
          : verdict,
    };
  }
  return { revisions, rule, evidence, childVerdict };
}
