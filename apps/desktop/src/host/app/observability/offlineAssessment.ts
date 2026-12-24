import { assessChildren } from "./assessmentChildren.ts";
import { assessRequirements, type Requirement } from "./assessmentRequirements.ts";
import { taskEvidence } from "./assessmentEvidence.ts";
import { anonymousId, fields, invalidInput, items } from "./assessmentFields.ts";
import { humanFeedback } from "./humanFeedback.ts";
import type { ToolReceipt } from "./verifyExport.ts";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  assessExecution,
  assessmentRuleVersion,
  type AssessmentInput,
  type ArtifactSnapshots,
} from "./assessment.ts";

const maxFileBytes = 4 * 1024 * 1024;
// One long verified task may contain up to half the detail ring in matched pairs.
const maxRowBytes = 512 * 1024;
const maxRows = 1024;
/** An ownership index from complete, verified export templates. */
type ExportTemplates = readonly {
  task: string;
  children?: readonly string[];
  decisions: readonly { attempt: string; receipt: ToolReceipt }[];
}[];
type ExportBinding = {
  attemptsByTask: Map<string, Map<string, ToolReceipt>>;
  childrenByTask: Map<string, Set<string>>;
  identities: Set<string>;
};

function exportBinding(templates: ExportTemplates): ExportBinding {
  const attemptsByTask = new Map<string, Map<string, ToolReceipt>>();
  const identities = new Set<string>();
  function reserve(value: string) {
    const id = anonymousId(value);
    if (identities.has(id)) throw invalidInput();
    identities.add(id);
    return id;
  }
  const childrenByTask = new Map<string, Set<string>>();
  for (const { task, decisions, children } of templates) {
    childrenByTask.set(anonymousId(task), new Set(children?.map(reserve)));
    attemptsByTask.set(
      reserve(task),
      new Map(decisions.map(({ attempt, receipt }) => [reserve(attempt), receipt])),
    );
  }
  return { attemptsByTask, identities, childrenByTask };
}

function readTask(
  value: unknown,
  seen: Set<string>,
  bound?: ExportBinding,
  snapshots?: ArtifactSnapshots,
  requirements: readonly Requirement[] = [],
) {
  function claim(value: unknown) {
    const id = anonymousId(value);
    if (seen.has(id)) throw invalidInput();
    seen.add(id);
    return id;
  }

  const row = fields(value, [
    "task",
    "decisions",
    "necessarySteps",
    "criteria",
    "childReview",
    "feedback",
  ]);
  const task = claim(row.task);
  const { revisions, rule, evidence, childVerdict } = taskEvidence(task, snapshots);
  const input: AssessmentInput = {
    task,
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
      const criterion = fields(value, [
        "applicable",
        "required",
        "weight",
        "observed",
        "source",
        "artifact",
      ]);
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

  const attempts = bound?.attemptsByTask.get(input.task);
  if (bound) {
    if (
      !attempts ||
      attempts.size !== input.decisions.length ||
      input.decisions.some(({ attempt }) => !attempt || !attempts.has(attempt))
    )
      throw invalidInput();
  }

  const checks = assessRequirements(task, requirements, snapshots, attempts);
  const childReview = assessChildren(
    row.childReview,
    claim,
    childVerdict,
    bound?.childrenByTask.get(task),
    bound?.identities,
  );
  const result = assessExecution(
    {
      ...input,
      requirements: checks.map((check) => check.observed),
      childReview,
    },
    snapshots,
  );
  return {
    kind: "task" as const,
    ...result,
    ...(checks.length && { requirements: checks }),
    ...(revisions.matched + revisions.changed + revisions.missing > 0 && { revisions }),
    // Receipts describe execution only. Never take them from editable JSONL.
    decisions: result.decisions.map((decision) => ({
      ...decision,
      receipt: decision.attempt ? attempts?.get(decision.attempt) : undefined,
    })),
    ...(row.feedback !== undefined && {
      feedbackExperimental: true,
      feedback: humanFeedback(row.feedback),
    }),
    childReview,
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
export function assessOfflineJsonl(
  input: Uint8Array,
  templates?: ExportTemplates,
  snapshots?: ArtifactSnapshots,
  requirements: readonly Requirement[] = [],
): string {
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
      return readTask(JSON.parse(line), seen, bound, snapshots, requirements);
    });
    if (requirements.some((r) => !rows.some((row) => row.task === r.task))) throw invalidInput();
    const taskOutcomes = { complete: 0, incomplete: 0, unknown: 0, "not-evaluable": 0 };
    for (const row of rows) taskOutcomes[row.taskCompletion.status]++;
    const judged = taskOutcomes.complete + taskOutcomes.incomplete;
    const eligible = judged + taskOutcomes.unknown;
    const summary = {
      kind: "batch",
      ruleVersion: assessmentRuleVersion,
      binding: bound ? "verified-export" : "standalone",
      tasks: rows.length,
      ...(bound && {
        // An assessed subset can score perfectly without representing the export.
        submissionOutcomes: {
          unassessed: bound.attemptsByTask.size - rows.length,
          confirmedComplete: taskOutcomes.complete,
          confirmedIncomplete: taskOutcomes.incomplete,
          unjudged: bound.attemptsByTask.size - judged,
          conservative: taskOutcomes.complete / bound.attemptsByTask.size,
        },
        submissionCoverage: {
          assessed: rows.length,
          submitted: bound.attemptsByTask.size,
          value: rows.length / bound.attemptsByTask.size,
        },
      }),
      toolAccuracy: pooled(rows, "toolAccuracy"),
      missedSteps: pooled(rows, "missedSteps"),
      taskOutcomes,
      taskSuccess: {
        judged,
        eligible,
        value: judged ? taskOutcomes.complete / judged : null,
        coverage: eligible ? judged / eligible : null,
        conservative: eligible ? taskOutcomes.complete / eligible : null,
      },
    };
    return [...rows, summary].map((row) => JSON.stringify(row) + "\n").join("");
  } catch {
    throw invalidInput();
  }
}

export async function assessOfflineFile(
  path: string,
  templates?: ExportTemplates,
  snapshots?: ArtifactSnapshots,
  requirements: readonly Requirement[] = [],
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
      return assessOfflineJsonl(buffer.subarray(0, length), templates, snapshots, requirements);
    } finally {
      await file.close();
    }
  } catch {
    throw invalidInput();
  }
}
