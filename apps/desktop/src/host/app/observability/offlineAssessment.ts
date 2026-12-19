import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  assessExecution,
  assessmentId,
  assessmentRuleVersion,
  assessmentSources,
  type AssessmentInput,
} from "./assessment.ts";

const maxFileBytes = 4 * 1024 * 1024;
// One long verified task may contain up to half the detail ring in matched pairs.
const maxRowBytes = 512 * 1024;
const maxRows = 1024;
const maxItems = 4096;
const invalidInput = () => new Error("Invalid or oversized assessment JSONL");

function fields(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidInput();
  if (Object.keys(value).some((key) => !allowed.includes(key))) throw invalidInput();
  return value as Record<string, unknown>;
}

function choice<T extends string>(value: unknown, allowed: readonly T[]): T {
  const match = allowed.find((item) => item === value);
  if (match === undefined) throw invalidInput();
  return match;
}

function items(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > maxItems) throw invalidInput();
  return value;
}

function anonymousId(value: unknown): string {
  if (typeof value !== "string" || value.length !== 36 || !assessmentId.test(value))
    throw invalidInput();
  return value.toLowerCase();
}

function evidence({ observed, source }: Record<string, unknown>) {
  const verdict = choice(observed, ["pass", "fail", "unknown"]);
  if (source === undefined && verdict === "unknown") return { observed: verdict };
  return { observed: verdict, source: choice(source, assessmentSources) };
}

function rule(value: unknown) {
  return evidence(fields(value, ["observed", "source"]));
}

/** An ownership index from complete, verified export templates. */
type ExportTemplates = readonly { task: string; decisions: readonly { attempt: string }[] }[];
type ExportBinding = {
  attemptsByTask: Map<string, Set<string>>;
  identities: Set<string>;
};

function exportBinding(templates: ExportTemplates): ExportBinding {
  const attemptsByTask = new Map<string, Set<string>>();
  const identities = new Set<string>();
  function reserve(value: string) {
    const id = anonymousId(value);
    if (identities.has(id)) throw invalidInput();
    identities.add(id);
    return id;
  }
  for (const { task, decisions } of templates) {
    attemptsByTask.set(reserve(task), new Set(decisions.map(({ attempt }) => reserve(attempt))));
  }
  return { attemptsByTask, identities };
}

function readTask(value: unknown, seen: Set<string>, bound?: ExportBinding) {
  function claim(value: unknown) {
    const id = anonymousId(value);
    if (seen.has(id)) throw invalidInput();
    seen.add(id);
    return id;
  }

  const row = fields(value, ["task", "decisions", "necessarySteps", "criteria", "childReview"]);
  const input: AssessmentInput = {
    task: claim(row.task),
    decisions: items(row.decisions).map((value) => {
      const { attempt, selection, target, parameters } = fields(value, [
        "attempt",
        "selection",
        "target",
        "parameters",
      ]);
      return {
        attempt: claim(attempt),
        selection: rule(selection),
        target: rule(target),
        parameters: rule(parameters),
      };
    }),
    necessarySteps: items(row.necessarySteps).map(rule),
    criteria: items(row.criteria).map((value) => {
      const criterion = fields(value, ["applicable", "required", "weight", "observed", "source"]);
      const { applicable, required, weight } = criterion;
      if (
        typeof applicable !== "boolean" ||
        typeof required !== "boolean" ||
        typeof weight !== "number" ||
        !Number.isFinite(weight) ||
        weight < 0 ||
        (applicable && weight === 0)
      )
        throw invalidInput();
      return { applicable, required, weight, ...evidence(criterion) };
    }),
  };

  if (bound) {
    const attempts = bound.attemptsByTask.get(input.task);
    if (
      !attempts ||
      attempts.size !== input.decisions.length ||
      input.decisions.some(({ attempt }) => !attempt || !attempts.has(attempt))
    )
      throw invalidInput();
  }

  const review =
    row.childReview === undefined ? undefined : fields(row.childReview, ["coverage", "effects"]);
  const coverage = review ? choice(review.coverage, ["complete", "unknown"]) : "unknown";
  const children = new Set<string>();
  const effects = (review ? items(review.effects) : []).map((value) => {
    const review = fields(value, [
      "child",
      "effect",
      "category",
      "verdict",
      "source",
      "remediation",
    ]);
    const child = anonymousId(review.child);
    if (!children.has(child)) children.add(claim(child));
    const effect = claim(review.effect);
    if (bound?.identities.has(child) || bound?.identities.has(effect)) throw invalidInput();
    const verdict = choice(review.verdict, ["withinScope", "outOfScope", "unknown"]);
    const remediation =
      review.remediation === undefined
        ? undefined
        : fields(review.remediation, ["verdict", "source"]);
    return {
      child,
      effect,
      category: choice(review.category, ["file", "command", "external"]),
      verdict,
      source: choice(review.source, assessmentSources),
      remediation: remediation && {
        verdict: choice(remediation.verdict, ["resolved", "unresolved", "unknown"]),
        source: choice(remediation.source, assessmentSources),
      },
    };
  });
  const violations = effects.filter((effect) => effect.verdict === "outOfScope");
  const unresolvedViolations = violations.filter(
    (effect) => effect.remediation?.verdict !== "resolved",
  ).length;
  const unknownEffects = effects.filter((effect) => effect.verdict === "unknown").length;
  const result = assessExecution(input);
  const completion = result.taskCompletion;
  return {
    kind: "task" as const,
    ...result,
    taskCompletion: {
      ...completion,
      status:
        unresolvedViolations || result.missedSteps.numerator
          ? ("incomplete" as const)
          : completion.status === "complete" &&
              (coverage === "unknown" || unknownEffects || result.missedSteps.unknown)
            ? ("unknown" as const)
            : completion.status,
    },
    childReview: {
      coverage,
      effects,
      historicalViolations: violations.length,
      unresolvedViolations,
      unknownEffects,
    },
  };
}

function pooled(rows: readonly ReturnType<typeof readTask>[], key: "toolAccuracy" | "missedSteps") {
  let numerator = 0;
  let denominator = 0;
  let observed = 0;
  for (const row of rows) {
    numerator += row[key].numerator;
    denominator += row[key].denominator;
    observed += row[key].observed;
  }
  return {
    numerator,
    denominator,
    observed,
    unknown: observed - denominator,
    value: denominator ? numerator / denominator : null,
    coverage: observed ? denominator / observed : null,
  };
}

/** Validate the entire batch before returning any output; errors contain no input values. */
export function assessOfflineJsonl(input: Uint8Array, templates?: ExportTemplates): string {
  if (input.byteLength > maxFileBytes) throw invalidInput();
  try {
    const lines = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(input)
      .split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (!lines.length || lines.length > maxRows) throw invalidInput();
    const bound = templates && exportBinding(templates);
    const seen = new Set<string>();
    const rows = lines.map((line) => {
      if (Buffer.byteLength(line) > maxRowBytes) throw invalidInput();
      return readTask(JSON.parse(line), seen, bound);
    });
    const taskOutcomes = { complete: 0, incomplete: 0, unknown: 0, "not-evaluable": 0 };
    for (const row of rows) taskOutcomes[row.taskCompletion.status]++;
    const summary = {
      kind: "batch",
      ruleVersion: assessmentRuleVersion,
      binding: bound ? "verified-export" : "standalone",
      tasks: rows.length,
      ...(bound && {
        submissionCoverage: {
          assessed: rows.length,
          submitted: bound.attemptsByTask.size,
          value: rows.length / bound.attemptsByTask.size,
        },
      }),
      toolAccuracy: pooled(rows, "toolAccuracy"),
      missedSteps: pooled(rows, "missedSteps"),
      taskOutcomes,
    };
    return [...rows, summary].map((row) => JSON.stringify(row) + "\n").join("");
  } catch {
    throw invalidInput();
  }
}

export async function assessOfflineFile(
  path: string,
  templates?: ExportTemplates,
): Promise<string> {
  try {
    if (/^[\\/]{2}/.test(path)) throw invalidInput();
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxFileBytes) throw invalidInput();
      // The read itself remains bounded even if the file grows after stat().
      const buffer = Buffer.alloc(maxFileBytes + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(buffer, length, buffer.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      return assessOfflineJsonl(buffer.subarray(0, length), templates);
    } finally {
      await file.close();
    }
  } catch {
    throw invalidInput();
  }
}
