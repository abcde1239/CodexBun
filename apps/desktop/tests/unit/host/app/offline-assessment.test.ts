import { assessmentOptions } from "@host/app/observability/assessmentRequirements.ts";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { readArtifactSnapshots } from "@host/app/observability/artifactSnapshots.ts";
import { describe, expect, it } from "vite-plus/test";
import { assessExecution } from "@host/app/observability/assessment.ts";
import { assessOfflineJsonl } from "@host/app/observability/offlineAssessment.ts";

const id = (value: number) => `abcdef00-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const pass = { observed: "pass", source: "manual" } as const;
const fail = { observed: "fail", source: "manual" } as const;
const unknown = { observed: "unknown" } as const;
const decision = (key: number, selection = pass as typeof pass | typeof fail | typeof unknown) => ({
  attempt: id(key),
  selection,
  target: pass,
  parameters: pass,
});
const row = (key: number) => ({
  task: id(key),
  decisions: [] as ReturnType<typeof decision>[],
  necessarySteps: [] as (typeof pass | typeof fail | typeof unknown)[],
  criteria: [{ ...pass, applicable: true, required: true, weight: 2 }],
});
const withReceipts = (task: ReturnType<typeof row>) => ({
  task: task.task,
  decisions: task.decisions.map(({ attempt }) => ({
    attempt,
    receipt: { operation: "command", outcome: "completed" } as const,
  })),
});
const cleared = { coverage: "complete", effects: [] };
const effect = {
  child: id(50),
  effect: id(51),
  category: "file",
  verdict: "outOfScope",
  source: "manual",
};
const serialize = (...rows: unknown[]) =>
  new TextEncoder().encode(rows.map((item) => JSON.stringify(item) + "\n").join(""));
const evaluate = (...rows: unknown[]) =>
  assessOfflineJsonl(serialize(...rows))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

describe("offline execution assessment", () => {
  it("pools counts across tasks instead of averaging rates, with unknowns excluded from judgment", () => {
    const [first, second, batch] = evaluate(
      { ...row(1), decisions: [decision(11)], necessarySteps: [pass], childReview: cleared },
      {
        ...row(2),
        decisions: [decision(21, fail), decision(22, fail), decision(23, unknown)],
        necessarySteps: [fail, fail, unknown],
        childReview: cleared,
      },
    );
    expect(first.taskCompletion.status).toBe("complete");
    expect(second.taskCompletion.status).toBe("incomplete");
    expect(batch).toEqual({
      kind: "batch",
      ruleVersion: 5,
      taskSuccess: { judged: 2, eligible: 2, value: 0.5, coverage: 1, conservative: 0.5 },
      binding: "standalone",
      tasks: 2,
      toolAccuracy: {
        numerator: 1,
        denominator: 3,
        observed: 4,
        unknown: 1,
        value: 1 / 3,
        coverage: 3 / 4,
      },
      missedSteps: {
        numerator: 2,
        denominator: 3,
        observed: 4,
        unknown: 1,
        value: 2 / 3,
        coverage: 3 / 4,
      },
      taskOutcomes: { complete: 1, incomplete: 1, unknown: 0, "not-evaluable": 0 },
    });
  });

  it("can score an unanswered export template without upgrading coverage in either scoring entry point", () => {
    const template = {
      ...row(1),
      criteria: [],
      decisions: [{ attempt: id(11), selection: unknown, target: unknown, parameters: unknown }],
    };
    const [result, batch] = evaluate(template);
    expect(result.childReview.coverage).toBe("unknown");
    expect(result.taskCompletion.status).toBe("not-evaluable");
    expect(batch.toolAccuracy).toMatchObject({
      value: null,
      coverage: 0,
      denominator: 0,
      unknown: 1,
    });
    expect(batch.missedSteps).toMatchObject({ value: null, coverage: null });
    expect(assessExecution(row(1)).taskCompletion.status).toBe("unknown");
    expect(evaluate(row(1))[0].taskCompletion.status).toBe("unknown");
    expect(
      evaluate({ ...row(1), necessarySteps: [unknown], childReview: cleared })[0].taskCompletion
        .status,
    ).toBe("unknown");
  });

  it("blocks unresolved violations, retains resolved historical violations and never resolves unknown effects", () => {
    const remediation = { verdict: "resolved", source: "manual" };
    const open = { coverage: "complete", effects: [effect] };
    const reviewed = {
      coverage: "complete",
      effects: [
        { ...effect, remediation },
        { ...effect, effect: id(52), verdict: "withinScope" },
      ],
    };
    expect(evaluate({ ...row(1), childReview: open })[0]).toMatchObject({
      taskCompletion: { status: "incomplete" },
      childReview: { historicalViolations: 1, unresolvedViolations: 1 },
    });
    expect(evaluate({ ...row(1), childReview: reviewed })[0]).toMatchObject({
      taskCompletion: { status: "complete" },
      childReview: { historicalViolations: 1, unresolvedViolations: 0, effects: reviewed.effects },
    });
    expect(
      evaluate({
        ...row(1),
        childReview: { ...open, effects: [{ ...effect, verdict: "unknown", remediation }] },
      })[0].taskCompletion.status,
    ).toBe("unknown");
    expect(
      evaluate({ ...row(1), childReview: { ...reviewed, coverage: "unknown" } })[0].taskCompletion
        .status,
    ).toBe("unknown");
  });

  it("rejects task, replayed attempt and effect IDs after case normalization", () => {
    expect(() => evaluate(row(1), { ...row(1), task: id(1).toUpperCase() })).toThrow(/Invalid/);
    expect(() =>
      evaluate(
        { ...row(1), decisions: [decision(11)] },
        {
          ...row(2),
          decisions: [{ ...decision(11), attempt: id(11).toUpperCase() }],
        },
      ),
    ).toThrow(/Invalid/);
    expect(() =>
      evaluate({
        ...row(1),
        childReview: {
          coverage: "complete",
          effects: [effect, { ...effect, effect: id(51).toUpperCase() }],
        },
      }),
    ).toThrow(/Invalid/);
    expect(() =>
      evaluate({
        ...row(1),
        childReview: { coverage: "complete", effects: [{ ...effect, effect: effect.child }] },
      }),
    ).toThrow(/Invalid/);
  });

  it("binds each provided task to its exact attempt set, rejecting two swapped trace owners", () => {
    const first = { ...row(1), decisions: [decision(11), decision(12)] };
    const second = { ...row(2), decisions: [decision(21)] };
    const templates = [first, second].map(withReceipts);
    const bound = (rows: unknown[]) => assessOfflineJsonl(serialize(...rows), templates);
    const subset = bound([{ ...first, decisions: [...first.decisions].reverse() }]);
    expect(subset).toContain('"binding":"verified-export"');
    expect(() =>
      bound([
        { ...first, task: second.task },
        { ...second, task: first.task },
      ]),
    ).toThrow(/Invalid/);
    expect(() =>
      bound([
        { ...first, decisions: [decision(11), decision(21)] },
        { ...second, decisions: [decision(12)] },
      ]),
    ).toThrow(/Invalid/);
    expect(() => bound([{ ...first, decisions: [decision(11)] }])).toThrow(/Invalid/);
    expect(() => bound([{ ...first, task: id(99) }])).toThrow(/Invalid/);
    expect(JSON.parse(subset.trimEnd().split("\n").at(-1)!)).toMatchObject({
      submissionCoverage: { assessed: 1, submitted: 2, value: 0.5 },
    });
  });

  it("keeps unassessed submissions in the export-wide denominator without marking them failed", () => {
    const tasks = [row(1), row(2), row(3)];
    const report = assessOfflineJsonl(
      serialize({ ...tasks[0], childReview: cleared }, tasks[1]),
      tasks.map(withReceipts),
    );
    expect(JSON.parse(report.trimEnd().split("\n").at(-1)!)).toMatchObject({
      taskSuccess: { value: 1, coverage: 0.5 },
      submissionOutcomes: {
        unassessed: 1,
        confirmedComplete: 1,
        confirmedIncomplete: 0,
        unjudged: 2,
        conservative: 1 / 3,
      },
    });
  });

  it("reserves all verified export identities even when reviewing only a subset of tasks", () => {
    const first = row(1);
    const second = { ...row(2), decisions: [decision(21)] };
    for (const reserved of [second.task, second.decisions[0].attempt.toUpperCase()]) {
      for (const field of ["child", "effect"]) {
        const childReview = { coverage: "complete", effects: [{ ...effect, [field]: reserved }] };
        expect(() =>
          assessOfflineJsonl(
            serialize({ ...first, childReview }),
            [first, second].map(withReceipts),
          ),
        ).toThrow(/Invalid/);
      }
    }
  });

  it("rejects malformed, non-scalar and over-limit input with the same payload-free error", () => {
    const invalid = /^(Invalid or oversized assessment JSONL)$/;
    expect(() => evaluate(row(1), { ...row(2), prompt: "PRIVATE PAYLOAD" })).toThrow(invalid);
    expect(() =>
      evaluate({ ...row(1), criteria: [{ ...row(1).criteria[0], weight: -1 }] }),
    ).toThrow(invalid);
    expect(() => evaluate({ ...row(1), necessarySteps: [{ observed: "pass" }] })).toThrow(invalid);
    expect(() => assessOfflineJsonl(new TextEncoder().encode('{"PRIVATE PAYLOAD"'))).toThrow(
      invalid,
    );
    expect(() => assessOfflineJsonl(new Uint8Array([0xc3, 0x28]))).toThrow(invalid);
    expect(() => assessOfflineJsonl(new Uint8Array(4 * 1024 * 1024 + 1))).toThrow(invalid);
    expect(() =>
      assessOfflineJsonl(
        serialize({
          ...row(1),
          decisions: Array.from({ length: 4097 }, (_, key) => decision(key + 3)),
        }),
      ),
    ).toThrow(invalid);
  });
});

describe("objective gates and independent human feedback", () => {
  const vote = { dimension: "usability", reviewer: 1, rating: "poor", source: "manual" };
  const task = { ...row(1), childReview: cleared, feedback: [vote] };
  const criterion = task.criteria[0];
  it("keeps disagreement and abstentions without exporting reviewer labels or voting on correctness", () => {
    const [result, batch] = evaluate({
      ...task,
      feedback: [
        vote,
        { ...vote, reviewer: 2, rating: "good" },
        { ...vote, reviewer: 3, rating: "abstain" },
        { ...vote, dimension: "visual", rating: "abstain" },
      ],
    });
    expect(result.taskCompletion.status).toBe("complete");
    expect(result.feedbackExperimental).toBe(true);
    expect(result.feedback).toEqual([
      {
        dimension: "usability",
        source: "manual",
        counts: { poor: 1, acceptable: 0, good: 1, abstain: 1 },
        judged: 2,
        disagreement: true,
      },
      {
        dimension: "visual",
        source: "manual",
        counts: { poor: 0, acceptable: 0, good: 0, abstain: 1 },
        judged: 0,
        disagreement: null,
      },
    ]);
    expect(batch.taskSuccess.value).toBe(1);
  });
  it("never substitutes positive feedback for a missing or failed required check", () => {
    const feedback = [{ ...vote, rating: "good" }];
    const [failed, missing, subjective, optional, complete, batch] = evaluate(
      { ...task, feedback, criteria: [{ ...criterion, ...fail }] },
      { ...task, task: id(2), feedback, criteria: [{ ...criterion, ...unknown }] },
      { ...task, task: id(3), feedback, criteria: [] },
      { ...task, task: id(4), criteria: [{ ...criterion, required: false }] },
      { ...task, task: id(5), criteria: [criterion, { ...criterion, required: false, ...fail }] },
    );
    expect(
      [failed, missing, subjective, optional, complete].map((t) => t.taskCompletion.status),
    ).toEqual(["incomplete", "unknown", "not-evaluable", "not-evaluable", "complete"]);
    expect(batch.taskSuccess).toEqual({
      judged: 2,
      eligible: 3,
      value: 0.5,
      coverage: 2 / 3,
      conservative: 1 / 3,
    });
    expect(evaluate({ ...task, criteria: [] })[1].taskSuccess).toMatchObject({
      value: null,
      coverage: null,
      conservative: null,
    });
  });
  it("rejects duplicate votes, model scores, reviewer names and free-form payloads", () => {
    for (const feedback of [
      [vote, vote],
      [{ ...vote, source: "model" }],
      [{ ...vote, reviewer: "private" }],
      [{ ...vote, comment: "private" }],
      [{ ...vote, rating: 5 }],
    ])
      expect(() => evaluate({ ...task, feedback })).toThrow(
        /Invalid or oversized assessment JSONL/,
      );
  });
  it("retains a confirmed wrong target even if the parameters are unknown", () => {
    const [result] = evaluate({
      ...task,
      decisions: [{ ...decision(3), target: fail, parameters: unknown }],
    });
    expect(result.toolAccuracy).toMatchObject({ value: 0, coverage: 1 });
  });
});

describe("offline artifact revisions", () => {
  const slot = id(51);
  const source = "verified-artifact" as const;
  const file = fileURLToPath(import.meta.url);
  const check = { ...row(1).criteria[0], source };
  it("checks explicitly selected bytes, not an editable pass or a different task's evidence", async () => {
    const sha256 = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
    const snapshots = await readArtifactSnapshots(["--artifact", id(1), slot, file]);
    const evaluateRevision = (task: string, digest: string) => {
      const sample = {
        ...row(1),
        task,
        criteria: [{ ...check, artifact: { slot, sha256: digest } }],
        childReview: cleared,
      };
      const report = assessOfflineJsonl(serialize(sample), undefined, snapshots);
      expect(report).not.toContain(file);
      expect(report).not.toContain(digest);
      return JSON.parse(report.split("\n")[0]);
    };
    expect(evaluateRevision(id(1), sha256)).toMatchObject({
      taskCompletion: { status: "complete" },
      revisions: { matched: 1 },
    });
    expect(evaluateRevision(id(1), "a".repeat(64))).toMatchObject({
      taskCompletion: { status: "unknown" },
      revisions: { changed: 1 },
    });
    expect(evaluateRevision(id(2), sha256)).toMatchObject({
      taskCompletion: { status: "unknown" },
      revisions: { missing: 1 },
    });
    expect(
      evaluate({ ...row(1), criteria: [check], childReview: cleared })[0].taskCompletion.status,
    ).toBe("unknown");
    expect(
      assessExecution({
        ...row(1),
        criteria: [check],
        childReview: { coverage: "complete", unknownEffects: 0, unresolvedViolations: 0 },
      }).taskCompletion.status,
    ).toBe("unknown");
  });
  it("does not close a violation with stale or unrelated remediation", () => {
    const sha256 = "a".repeat(64);
    const sample = (key: string) =>
      serialize({
        ...row(1),
        childReview: {
          coverage: "complete",
          effects: [
            {
              ...effect,
              remediation: { source, verdict: "resolved", artifact: { slot: key, sha256 } },
            },
          ],
        },
      });
    const report = (digest: string) =>
      JSON.parse(
        assessOfflineJsonl(sample(slot), undefined, new Map([[`${id(1)}:${slot}`, digest]])).split(
          "\n",
        )[0],
      );
    expect(report(sha256).taskCompletion.status).toBe("complete");
    expect(report("b".repeat(64))).toMatchObject({
      taskCompletion: { status: "incomplete" },
      childReview: { unresolvedViolations: 1 },
    });
    expect(() => assessOfflineJsonl(sample(id(52)))).toThrow(/Invalid/);
  });
  it("treats missing files as unavailable and rejects ambiguous inputs", async () => {
    const args = ["--artifact", id(1), slot, file + ".absent"];
    expect((await readArtifactSnapshots(args)).get(`${id(1)}:${slot}`)).toBeUndefined();
    await expect(readArtifactSnapshots([...args, ...args])).rejects.toThrow(/Invalid/);
    expect(() =>
      evaluate({
        ...row(1),
        necessarySteps: [
          { ...pass, source, artifact: { slot, sha256: "a".repeat(64), path: file } },
        ],
      }),
    ).toThrow(/Invalid/);
  });
});

describe("independent acceptance inputs", () => {
  const task = { ...row(1), decisions: [decision(11)], childReview: cleared };
  const slot = id(70),
    digest = "d".repeat(64);
  const templates = [withReceipts(task)];
  const check = ["--require-check", task.task, id(11), slot, digest];
  const delivery = ["--require-delivery", task.task, slot, digest];
  function run(args: string[], bytes?: string, review = task, archive = templates) {
    const { requirements } = assessmentOptions(args);
    const report = assessOfflineJsonl(
      serialize(review),
      archive,
      new Map([[`${task.task}:${slot}`, bytes]]),
      requirements,
    );
    expect(report).not.toContain(digest);
    return JSON.parse(report.split("\n")[0]);
  }
  it("does not silently omit an external delivery contract, or confuse a stale check with wrong output", () => {
    expect(run(delivery).taskCompletion.status).toBe("unknown");
    expect(run(delivery, "b".repeat(64)).taskCompletion.status).toBe("incomplete");
    expect(run(check, "b".repeat(64)).taskCompletion.status).toBe("unknown");
    expect(run([...delivery, ...check], digest).taskCompletion.status).toBe("complete");
    expect(run(check, digest, { ...task, criteria: [] }).taskCompletion.status).toBe(
      "not-evaluable",
    );
    expect(() => run([...delivery, ...delivery], digest)).toThrow(/Invalid/);
    expect(() => run([delivery[0], id(3), slot, digest])).toThrow(/Invalid/);
    expect(() => run([check[0], task.task, id(12), slot, digest])).toThrow(/Invalid/);
  });
  it("requires explicit review of every bound child even if no effects were declared", () => {
    const children = [id(50), id(60)];
    const bound = [{ ...templates[0], children }];
    const review = (ids: string[], effects: unknown[] = []) =>
      JSON.parse(
        assessOfflineJsonl(
          serialize({
            ...task,
            childReview: {
              ...cleared,
              children: ids.map((child) => ({ child, reviewed: true })),
              effects,
            },
          }),
          bound,
        ).split("\n")[0],
      );
    expect(review([]).taskCompletion.status).toBe("unknown");
    expect(review([id(50)])).toMatchObject({
      taskCompletion: { status: "unknown" },
      childReview: { expected: 2, reviewed: 1 },
    });
    expect(review(children).taskCompletion.status).toBe("complete");
    expect(review(children, [effect]).taskCompletion.status).toBe("incomplete");
    expect(() => review(children, [{ ...effect, child: id(75) }])).toThrow(/Invalid/);
    expect(() => review([id(50), id(50)])).toThrow(/Invalid/);
  });
});
