import { anonymousId, invalidInput } from "./assessmentFields.ts";
import { revisionStatus, type ArtifactSnapshots, type Evidence } from "./assessment.ts";
import type { ToolReceipt } from "./verifyExport.ts";

// Independent of editable annotations. A check pins the bytes reviewed at that
// attempt; a delivery specifies exact expected bytes in a controlled fixture.
export type Requirement = { task: string; slot: string; sha256: string; attempt?: string };
export function assessmentOptions(args: readonly string[]) {
  const files: string[] = [];
  const requirements: Requirement[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < args.length;) {
    const flag = args[i++];
    if (flag === "--artifact") {
      files.push(flag, ...args.slice(i, i + 3));
      i += 3;
      continue;
    }
    if ((flag !== "--require-check" && flag !== "--require-delivery") || requirements.length >= 64)
      throw invalidInput();
    const task = anonymousId(args[i++]);
    const attempt = flag === "--require-check" ? anonymousId(args[i++]) : undefined;
    const slot = anonymousId(args[i++]);
    const sha256 = args[i++];
    const key = `${task}:${attempt ?? "delivery"}:${slot}`;
    if (seen.has(key) || !sha256 || !/^[a-f0-9]{64}$/i.test(sha256)) throw invalidInput();
    seen.add(key);
    requirements.push({ task, slot, sha256: sha256.toLowerCase(), attempt });
  }
  return { files, requirements };
}

export function assessRequirements(
  task: string,
  requirements: readonly Requirement[],
  snapshots?: ArtifactSnapshots,
  attempts?: ReadonlyMap<string, ToolReceipt>,
) {
  return requirements
    .filter((r) => r.task === task)
    .map((r) => {
      const receipt = r.attempt ? attempts?.get(r.attempt) : undefined;
      if (r.attempt && receipt?.operation !== "command") throw invalidInput();
      const revision = revisionStatus(task, r, snapshots);
      let observed: Evidence = "unknown";
      if (revision === "matched") observed = receipt?.outcome === "failed" ? "fail" : "pass";
      else if (!r.attempt && revision === "changed") observed = "fail";
      return { slot: r.slot, attempt: r.attempt, revision, observed };
    });
}
