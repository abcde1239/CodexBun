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
      ruleVersion: 1,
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

  it("can score an unanswered export template without upgrading coverage or changing legacy scoring", () => {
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
    expect(assessExecution(row(1)).taskCompletion.status).toBe("complete");
    expect(evaluate(row(1))[0].taskCompletion.status).toBe("unknown");
    expect(
      evaluate({ ...row(1), necessarySteps: [unknown], childReview: cleared })[0].taskCompletion
        .status,
    ).toBe("unknown");
  });

  it("blocks unresolved violations, retains resolved historical violations and never resolves unknown effects", () => {
    const remediation = { verdict: "resolved", source: "verified-artifact" };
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
    const templates = [first, second];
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

  it("reserves all verified export identities even when reviewing only a subset of tasks", () => {
    const first = row(1);
    const second = { ...row(2), decisions: [decision(21)] };
    for (const reserved of [second.task, second.decisions[0].attempt.toUpperCase()]) {
      for (const field of ["child", "effect"]) {
        const childReview = { coverage: "complete", effects: [{ ...effect, [field]: reserved }] };
        expect(() =>
          assessOfflineJsonl(serialize({ ...first, childReview }), [first, second]),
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
