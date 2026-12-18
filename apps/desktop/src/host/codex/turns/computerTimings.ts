import { pauseComputerExecution } from "../../platform/computer/executionDeadline.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";

// Retain a strong channel reference (including when nothing is publishing yet).
const timings = channel("codexbun.computer.timings");
const activeTool = new AsyncLocalStorage<() => () => void>();
let nextTurn = 0;
type Tool = "computer_use" | "browser_exec" | "clarify";
type Notification = "turn" | "item";

type Event =
  | { phase: "start" | "first_notification" | "first_item_notification" | "finish" }
  | { phase: "tool_request"; tool: Tool; call: number; sincePreviousResultMs?: number }
  | {
      phase: "tool_result";
      tool: Tool;
      call: number;
      elapsedMs: number;
      outcome: "returned" | "failed" | "aborted";
      images: 0 | 1;
      omittedImage: boolean;
      textBytes: number;
    }
  | { phase: "duplicate_request"; tool: Tool; call: number }
  | { phase: "approval"; tool: Tool; call: number; elapsedMs: number };

// This tracks the time between displaying a scoped approval and receiving an
// answer or closing it; it excludes target revalidation and captures no choice.
export function beginComputerApprovalTiming(): (() => void) | undefined {
  const resume = pauseComputerExecution();
  const finish = activeTool.getStore()?.();
  if (!resume) return finish;
  return () => {
    resume();
    finish?.();
  };
}

export function createComputerTimings() {
  const stderr = process.env.CODEXBUN_COMPUTER_TIMINGS === "1";
  if (!stderr && !timings.hasSubscribers) return;
  const turn = ++nextTurn;
  const now = () => performance.now();
  let started: number | undefined;
  let bound: string | undefined;
  let firstNotification = false;
  let firstItem = false;
  let finished = false;
  let nextCall = 0;
  let lastResult: number | undefined;
  let inflight = 0;
  const early = new Map<string, { first: number; item?: number }>();
  const ms = (value: number) => Math.max(0, Math.round(value));
  function emit(event: Event, at = now()) {
    if (started === undefined) return;
    const record = { turn, sinceStartMs: ms(at - started), ...event };
    if (stderr) {
      try {
        process.stderr.write(`codexbun.computer.timings ${JSON.stringify(record)}\n`);
      } catch {
        // An unavailable diagnostic sink must not affect the turn.
      }
    }
    if (timings.hasSubscribers) timings.publish(record);
  }
  function first(at: number, item?: number) {
    if (!firstNotification) {
      firstNotification = true;
      emit({ phase: "first_notification" }, at);
    }
    if (!firstItem && item !== undefined) {
      firstItem = true;
      emit({ phase: "first_item_notification" }, item);
    }
  }
  return {
    start() {
      started = now();
      emit({ phase: "start" }, started);
    },
    noteNotification(id: unknown, kind: Notification) {
      if (started === undefined || finished || typeof id !== "string" || id.length > 256) return;
      const at = now();
      const item = kind === "item" ? at : undefined;
      if (bound === id) first(at, item);
      else if (!bound) {
        const entry = early.get(id);
        if (entry) entry.item ??= item;
        else if (early.size < 8) early.set(id, { first: at, item });
      }
    },
    bind(id: string) {
      bound = id;
      const seenAt = early.get(id);
      early.clear();
      if (seenAt !== undefined) first(seenAt.first, seenAt.item);
    },
    close() {
      if (finished) return;
      finished = true;
      early.clear();
      emit({ phase: "finish" });
    },
    request(tool: Tool, receivedAt: number) {
      const call = ++nextCall;
      const gap =
        inflight === 0 && lastResult !== undefined && lastResult <= receivedAt
          ? { sincePreviousResultMs: ms(receivedAt - lastResult) }
          : {};
      inflight++;
      emit({ phase: "tool_request", tool, call, ...gap }, receivedAt);
      return {
        run<T>(work: () => T): T {
          return activeTool.run(() => {
            const approvalStarted = now();
            let open = true;
            return () => {
              if (!open) return;
              open = false;
              const at = now();
              emit({ phase: "approval", tool, call, elapsedMs: ms(at - approvalStarted) }, at);
            };
          }, work);
        },
        duplicate(at: number) {
          emit({ phase: "duplicate_request", tool, call }, at);
        },
        result(
          outcome: "returned" | "failed" | "aborted",
          textBytes: number,
          images: 0 | 1,
          omittedImage: boolean,
        ) {
          const at = now();
          inflight--;
          lastResult = at;
          emit(
            {
              phase: "tool_result",
              tool,
              call,
              elapsedMs: ms(at - receivedAt),
              outcome,
              textBytes,
              images,
              omittedImage,
            },
            at,
          );
        },
      };
    },
  };
}

export type ComputerTimings = NonNullable<ReturnType<typeof createComputerTimings>>;
