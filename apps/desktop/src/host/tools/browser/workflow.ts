import { setTimeout as delay } from "node:timers/promises";
import { invalid, notAllowed, stopped } from "./errors.ts";
import { extractLimit, extractTextEnd } from "./extract.ts";
import { allowedKeys, record } from "./request.ts";

export type WorkflowCondition =
  | { test: "exists" | "not_exists" | "visible" | "not_visible"; selector: string }
  | { test: "result_set"; name: string };
export type WorkflowStep =
  | { step: "page_info"; save_as: string }
  | { step: "extract"; save_as: string; offset: number; limit: number }
  | { step: "if"; when: WorkflowCondition; on_true: WorkflowStep[]; on_false: WorkflowStep[] }
  | {
      step: "repeat";
      while: WorkflowCondition;
      max_iterations: number;
      interval_ms: number;
      steps: WorkflowStep[];
    };
export type WorkflowAction = { action: "workflow"; tab_id?: string; name: string } & (
  | { operation: "define"; steps: WorkflowStep[]; max_steps?: number }
  | { operation: "run" | "restart"; max_steps: number }
  | { operation: "status"; result?: string }
  | { operation: "clear" }
);

const maxSteps = 24;
const maxDepth = 4;
const maxTotal = 128;
const maxIterations = 8;
const maxTick = 8;
const maxNames = 8;
const namePattern = "^[A-Za-z][A-Za-z0-9_-]{0,31}$";
const workflowName = { type: "string", pattern: namePattern };
// Small top-level tool schema. The parser validates the full nested program before approval.
export const workflowProperties = {
  operation: { enum: ["define", "run", "restart", "status", "clear"] },
  name: workflowName,
  result: {
    ...workflowName,
    description: "For status only. Returns just this saved result with the full text budget.",
  },
  steps: {
    type: "array",
    minItems: 1,
    maxItems: maxSteps,
    items: { type: "object" },
    description:
      'For define only. Steps: {step:"page_info",save_as}; {step:"extract",save_as,offset?,limit?}; {step:"if",when,on_true,on_false?}; {step:"repeat",while,max_iterations,interval_ms?,steps}. Conditions: {test:"exists"|"not_exists"|"visible"|"not_visible",selector} or {test:"result_set",name}. Extension templates use {step:"extract",offset?,limit?} or {step:"list_controls"} without save_as; run with the current page_id.',
  },
  max_steps: {
    type: "integer",
    minimum: 1,
    maximum: maxTick,
    description: "For run or restart; also runs the first slice when supplied with define.",
  },
};

function name(value: unknown) {
  if (typeof value !== "string" || !new RegExp(namePattern).test(value)) throw invalid();
  return value;
}
function integer(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw invalid();
  return value;
}
function condition(value: unknown): WorkflowCondition {
  if (!record(value)) throw invalid();
  if (value.test === "result_set" && allowedKeys(value, ["test", "name"]))
    return { test: value.test, name: name(value.name) };
  if (
    (value.test === "exists" ||
      value.test === "not_exists" ||
      value.test === "visible" ||
      value.test === "not_visible") &&
    allowedKeys(value, ["test", "selector"]) &&
    typeof value.selector === "string" &&
    value.selector.trim().length > 0 &&
    value.selector.length <= 500
  )
    return { test: value.test, selector: value.selector };
  throw invalid();
}

function parseSteps(input: unknown) {
  let nodes = 0;
  const variables = new Set<string>();
  function parse(
    list: unknown,
    depth: number,
    empty = false,
  ): { steps: WorkflowStep[]; cost: number } {
    if (
      !Array.isArray(list) ||
      list.length > maxSteps ||
      (!empty && !list.length) ||
      depth > maxDepth
    )
      throw invalid();
    let cost = 0;
    const steps = Array.from(list, (value: unknown): WorkflowStep => {
      if (++nodes > maxSteps || !record(value)) throw invalid();
      if (value.step === "page_info" || value.step === "extract") {
        const save_as = name(value.save_as);
        variables.add(save_as);
        if (variables.size > maxNames) throw invalid();
        cost++;
        if (value.step === "page_info" && allowedKeys(value, ["step", "save_as"]))
          return { step: "page_info", save_as };
        if (value.step === "extract" && allowedKeys(value, ["step", "save_as", "offset", "limit"]))
          return {
            step: "extract",
            save_as,
            offset: value.offset === undefined ? 0 : integer(value.offset, 0, extractTextEnd - 1),
            limit: value.limit === undefined ? extractLimit : integer(value.limit, 1, extractLimit),
          };
      }
      if (value.step === "if" && allowedKeys(value, ["step", "when", "on_true", "on_false"])) {
        const when = condition(value.when);
        const yes = parse(value.on_true, depth + 1);
        const no =
          value.on_false === undefined
            ? { steps: [], cost: 0 }
            : parse(value.on_false, depth + 1, true);
        cost += 1 + Math.max(yes.cost, no.cost);
        return { step: "if", when, on_true: yes.steps, on_false: no.steps };
      }
      if (
        value.step === "repeat" &&
        allowedKeys(value, ["step", "while", "max_iterations", "interval_ms", "steps"])
      ) {
        const test = condition(value.while);
        const max_iterations = integer(value.max_iterations, 1, maxIterations);
        const interval_ms =
          value.interval_ms === undefined ? 100 : integer(value.interval_ms, 100, 1_000);
        const body = parse(value.steps, depth + 1);
        cost += max_iterations * (1 + body.cost);
        return { step: "repeat", while: test, max_iterations, interval_ms, steps: body.steps };
      }
      throw invalid();
    });
    if (cost > maxTotal) throw invalid();
    return { steps, cost };
  }
  return parse(input, 1).steps;
}

export function parseWorkflowAction(
  input: Record<string, unknown>,
  tab_id?: string,
): WorkflowAction {
  const operation = input.operation;
  const base = { action: "workflow" as const, name: name(input.name), tab_id };
  const keys = ["action", "tab_id", "name", "operation"];
  if (operation === "define" && allowedKeys(input, [...keys, "steps", "max_steps"]))
    return {
      ...base,
      operation,
      steps: parseSteps(input.steps),
      max_steps: input.max_steps === undefined ? undefined : integer(input.max_steps, 1, maxTick),
    };
  if (
    (operation === "run" || operation === "restart") &&
    allowedKeys(input, [...keys, "max_steps"])
  )
    return {
      ...base,
      operation,
      max_steps: input.max_steps === undefined ? maxTick : integer(input.max_steps, 1, maxTick),
    };
  if (operation === "status" && allowedKeys(input, [...keys, "result"]))
    return {
      ...base,
      operation,
      ...(input.result === undefined ? {} : { result: name(input.result) }),
    };
  if (operation === "clear" && allowedKeys(input, keys)) return { ...base, operation };
  throw invalid();
}

type Block = {
  steps: WorkflowStep[];
  index: number;
  iterations: number;
  nextCheck?: number;
  repeatDelay?: number;
};
type WorkflowState = {
  program: WorkflowStep[];
  stack: Block[];
  results: Map<string, unknown>;
  executed: number;
};
type ReadStep = Extract<WorkflowStep, { save_as: string }>;
type BrowserCondition = Extract<WorkflowCondition, { selector: string }>;
const initial = (program: WorkflowStep[]): WorkflowState => ({
  program,
  stack: [{ steps: program, index: 0, iterations: 0 }],
  results: new Map(),
  executed: 0,
});

const encodedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const resultBudget = 14_000;

function projectResult(value: unknown, budget: number): unknown {
  if (encodedBytes(value) <= budget) return value;
  if (!record(value) || typeof value.text !== "string") return { truncated: true };
  const { text, ...metadata } = value;
  // Keep extraction offsets and visibility metadata. A full result can be retrieved by name.
  const header: Record<string, unknown> = { ...metadata, text_truncated: true };
  if (encodedBytes({ ...header, text: "" }) > budget) {
    header.url = typeof header.url === "string" ? header.url.slice(0, 128) : undefined;
    header.title = typeof header.title === "string" ? header.title.slice(0, 64) : undefined;
  }
  if (encodedBytes({ ...header, text: "" }) > budget) return { truncated: true };
  let left = 0;
  let right = text.length;
  while (left < right) {
    const size = Math.ceil((left + right) / 2);
    if (encodedBytes({ ...header, text: text.slice(0, size) }) <= budget) left = size;
    else right = size - 1;
  }
  return { ...header, text: text.slice(0, left).replace(/[\uD800-\uDBFF]$/, "") };
}

function summarize(state: WorkflowState, result?: string) {
  const entries =
    result === undefined
      ? [...state.results]
      : state.results.has(result)
        ? [[result, state.results.get(result)] as const]
        : [];
  const budget = Math.floor(resultBudget / Math.max(1, entries.length));
  return {
    status: !state.stack.length ? "completed" : state.executed ? "paused" : "defined",
    executed_steps: state.executed,
    ...(result !== undefined && { result, result_found: entries.length !== 0 }),
    results: Object.fromEntries(entries.map(([key, value]) => [key, projectResult(value, budget)])),
  };
}

export function createWorkflowEnvironment() {
  const definitions = new Map<string, WorkflowState>();
  return {
    async call(
      action: WorkflowAction,
      validate: () => Promise<void>,
      read: (step: ReadStep) => Promise<unknown>,
      matches: (test: BrowserCondition) => Promise<boolean>,
      signal: AbortSignal,
    ) {
      const { name, operation } = action;
      if (operation === "clear") {
        await validate();
        return { name, status: definitions.delete(name) ? "cleared" : "missing" };
      }
      const previous = definitions.get(name);
      if (operation === "define" && (previous || definitions.size >= maxNames)) throw notAllowed();
      if (operation !== "define" && !previous) {
        await validate();
        return { name, status: "missing" };
      }
      const state =
        operation === "define"
          ? initial(action.steps)
          : operation === "restart"
            ? initial(previous!.program)
            : {
                ...previous!,
                stack: previous!.stack.map((block) => ({ ...block })),
                results: new Map(previous!.results),
              };
      if (operation === "status") {
        await validate();
        return { name, ...summarize(state, action.result) };
      }
      const test = (condition: WorkflowCondition) =>
        condition.test === "result_set" ? state.results.has(condition.name) : matches(condition);
      const push = (steps: WorkflowStep[], repeatDelay?: number) => {
        if (steps.length) state.stack.push({ steps, index: 0, iterations: 0, repeatDelay });
      };
      let remaining = ("max_steps" in action ? action.max_steps : undefined) ?? 0;
      while (state.stack.length) {
        const block = state.stack.at(-1)!;
        const step = block.steps[block.index];
        if (!step) {
          state.stack.pop();
          const parent = state.stack.at(-1);
          if (parent && block.repeatDelay !== undefined)
            parent.nextCheck = performance.now() + block.repeatDelay;
          continue;
        }
        if (step.step === "repeat" && block.iterations >= step.max_iterations) {
          block.iterations = 0;
          block.nextCheck = undefined;
          block.index++;
          continue;
        }
        if (!remaining) break;
        remaining--;
        if (++state.executed > maxTotal) throw stopped();
        if (step.step === "repeat" && block.nextCheck !== undefined) {
          const wait = Math.ceil(block.nextCheck - performance.now());
          if (wait > 0) await delay(wait, undefined, { signal });
          block.nextCheck = undefined;
        }
        await validate();
        if (step.step === "repeat") {
          if (await test(step.while)) {
            block.iterations++;
            push(step.steps, step.interval_ms);
          } else {
            block.iterations = 0;
            block.index++;
          }
        } else {
          block.index++;
          if (step.step === "if") push((await test(step.when)) ? step.on_true : step.on_false);
          else {
            const value = await read(step);
            state.results.set(step.save_as, projectResult(value ?? null, resultBudget));
          }
        }
      }
      await validate();
      definitions.set(name, state);
      return { name, ...summarize(state) };
    },
  };
}
