import { isComputerToolName } from "@shared/computer/computerStepOutcome.ts";
import {
  ComputerObservation,
  DesktopToolError,
  desktopToolErrorMessage,
  type DesktopToolSpec,
  type DesktopTools,
} from "../../platform/toolContract.ts";
import type { ObservationContentItems } from "../../platform/observationResult.ts";
import { computerExecutionDeadline } from "../../platform/computer/executionDeadline.ts";
import type { ComputerTimings } from "./computerTimings.ts";
import { createScreenDelivery } from "../../platform/observationScreen.ts";

export type DesktopToolResult = {
  success: boolean;
  contentItems: ObservationContentItems;
};

export const unavailableDesktopTool: DesktopToolResult = {
  success: false,
  contentItems: [{ type: "inputText", text: "Desktop tool unavailable." }],
};

const MAX_ARGUMENT_BYTES = 16_384;
// Clarify allows five questions with long prompts and choices. Its receipt echoes those
// plus five long answers. Leave room for up to six bytes per code unit in JSON escapes.
const MAX_CLARIFY_ARGUMENT_BYTES = 160 * 1024;
const MAX_CLARIFY_RESULT_BYTES = 320 * 1024;
const MAX_RESULT_BYTES = 16_384;
const MAX_TURN_CALLS = 64;
const MAX_PENDING_CALLS = 8;
const TOOL_TIMEOUT_MS = 120_000;

function boundedJson(value: unknown, maxBytes: number): string {
  let budget = maxBytes;
  const visit = (entry: unknown, depth: number) => {
    if (depth > 24 || --budget < 0) throw new Error("Desktop tool JSON exceeds limits");
    if (typeof entry === "string") budget -= Buffer.byteLength(entry);
    else if (typeof entry === "number" && Number.isFinite(entry)) return;
    else if (entry === null || typeof entry === "boolean") return;
    else if (typeof entry === "object" && entry !== null) {
      if (Array.isArray(entry)) {
        if (entry.length > budget) throw new Error("Desktop tool JSON exceeds limits");
        for (const element of entry) visit(element, depth + 1);
      } else {
        const prototype: unknown = Object.getPrototypeOf(entry);
        if (prototype !== null && prototype !== Object.prototype)
          throw new Error("Invalid desktop tool JSON");
        for (const key of Object.keys(entry)) {
          budget -= Buffer.byteLength(key);
          const descriptor = Object.getOwnPropertyDescriptor(entry, key);
          if (!descriptor || !("value" in descriptor)) throw new Error("Invalid desktop tool JSON");
          visit(descriptor.value, depth + 1);
        }
      }
    } else throw new Error("Invalid desktop tool JSON");
    if (budget < 0) throw new Error("Desktop tool JSON exceeds limits");
  };
  visit(value, 0);
  const json = JSON.stringify(value);
  if (typeof json !== "string" || Buffer.byteLength(json) > maxBytes)
    throw new Error("Desktop tool JSON exceeds limits");
  return json;
}

export function prepareDesktopToolSpecs(specs: readonly DesktopToolSpec[]) {
  if (!Array.isArray(specs) || specs.length > 32) throw new Error("Invalid desktop tool specs");
  const names = new Set<string>();
  return Array.from(specs, (spec) => {
    if (
      !spec ||
      (spec.type !== undefined && spec.type !== "function") ||
      typeof spec.name !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(spec.name) ||
      names.has(spec.name) ||
      typeof spec.description !== "string" ||
      !spec.description.trim() ||
      Buffer.byteLength(spec.description) > 2048 ||
      !spec.inputSchema ||
      typeof spec.inputSchema !== "object" ||
      Array.isArray(spec.inputSchema) ||
      (spec.deferLoading !== undefined && spec.deferLoading !== false)
    )
      throw new Error("Invalid desktop tool spec");
    names.add(spec.name);
    return {
      type: "function" as const,
      name: spec.name,
      description: spec.description,
      inputSchema: JSON.parse(boundedJson(spec.inputSchema, MAX_ARGUMENT_BYTES)) as object,
      ...(spec.deferLoading === undefined ? {} : { deferLoading: spec.deferLoading }),
    };
  });
}

function validId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= 256 && !!value.trim() && value === value.trim()
  );
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(fallback);
    const abort = () => resolve(fallback);
    const finish = (value: T) => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    };
    signal.addEventListener("abort", abort, { once: true });
    void promise.then(finish, () => finish(fallback));
  });
}

function matchesContent(items: unknown, expected: DesktopToolResult["contentItems"]): boolean {
  return (
    Array.isArray(items) &&
    items.length === expected.length &&
    expected.every((entry, index) => {
      const echoed = items[index];
      return (
        entry &&
        echoed?.type === entry.type &&
        (entry.type === "inputText"
          ? echoed.text === entry.text
          : echoed.imageUrl === entry.imageUrl)
      );
    })
  );
}

export function createDesktopToolTurn(
  threadId: string,
  names: ReadonlySet<string>,
  call: DesktopTools["call"],
  timings?: ComputerTimings,
) {
  const lifetime = new AbortController();
  const screenDelivery = createScreenDelivery(lifetime.signal);
  const receipt = Promise.withResolvers<string | null>();
  const calls = new Map<
    string,
    {
      fingerprint: string;
      result: Promise<DesktopToolResult>;
      timing?: ReturnType<ComputerTimings["request"]>;
    }
  >();
  const observations = new Map<
    string,
    {
      tool: string;
      result: DesktopToolResult;
      confirm: () => void;
    }
  >();
  let boundTurn: string | undefined;
  let pending = 0;
  let waiting = 0;

  return {
    bind(turnId: string) {
      if (boundTurn !== undefined || lifetime.signal.aborted) return;
      boundTurn = turnId;
      receipt.resolve(turnId);
    },
    complete(owner: unknown, turnId: unknown, item: unknown) {
      if (
        lifetime.signal.aborted ||
        owner !== threadId ||
        turnId !== boundTurn ||
        !item ||
        typeof item !== "object"
      )
        return;
      const { type, id, namespace, tool, status, success, contentItems } = item as Record<
        string,
        unknown
      >;
      if (type !== "dynamicToolCall" || typeof id !== "string" || namespace != null) return;
      const observation = observations.get(id);
      if (!observation || observation.tool !== tool) return;
      observations.delete(id);
      // App Server echoes the client result in the completed item. In the absence of
      // the exact payload (including the image on full sends), keep sending full frames.
      // The server request signal already ends during a normal response. The turn and
      // recipient lifetimes, plus this completion event, govern the frame reference.
      if (
        status === "completed" &&
        success === true &&
        matchesContent(contentItems, observation.result.contentItems)
      )
        observation.confirm();
    },
    close() {
      lifetime.abort();
      receipt.resolve(null);
      calls.clear();
      observations.clear();
    },
    async request(params: unknown, signal: AbortSignal): Promise<DesktopToolResult> {
      if (!params || typeof params !== "object" || signal.aborted || lifetime.signal.aborted)
        return unavailableDesktopTool;
      const receivedAt = timings ? performance.now() : 0;
      const {
        namespace,
        tool,
        arguments: args,
        threadId: owner,
        turnId,
        callId,
      } = params as Record<string, unknown>;
      // 0.172 emits null for the flat namespace; omitted is equivalent on its Rust wire.
      if (
        owner !== threadId ||
        (namespace !== null && namespace !== undefined) ||
        typeof tool !== "string" ||
        !names.has(tool) ||
        !validId(turnId) ||
        !validId(callId) ||
        waiting >= MAX_PENDING_CALLS
      )
        return unavailableDesktopTool;
      const clarify = tool === "clarify";
      let fingerprint: string;
      try {
        fingerprint =
          tool + ":" + boundedJson(args, clarify ? MAX_CLARIFY_ARGUMENT_BYTES : MAX_ARGUMENT_BYTES);
      } catch {
        return unavailableDesktopTool;
      }
      waiting++;
      const ownedTurn = await untilAborted(receipt.promise, signal, null);
      waiting--;
      if (ownedTurn !== turnId || lifetime.signal.aborted || signal.aborted)
        return unavailableDesktopTool;
      const computer = isComputerToolName(tool);
      const previous = calls.get(callId);
      if (previous) {
        if (previous.fingerprint !== fingerprint) return unavailableDesktopTool;
        previous.timing?.duplicate(receivedAt);
        return untilAborted(previous.result, signal, unavailableDesktopTool);
      }
      if (calls.size >= MAX_TURN_CALLS || pending >= MAX_PENDING_CALLS)
        return unavailableDesktopTool;
      const deadline = computer ? computerExecutionDeadline(TOOL_TIMEOUT_MS) : undefined;
      const workSignal = AbortSignal.any([
        signal,
        lifetime.signal,
        // A blocking human question lasts until the owning request or turn ends.
        ...(clarify ? [] : [deadline?.signal ?? AbortSignal.timeout(TOOL_TIMEOUT_MS)]),
      ]);
      const timing = computer || clarify ? timings?.request(tool, receivedAt) : undefined;
      let omittedImage = false;
      pending++;
      const work = Promise.resolve()
        .then(async (): Promise<DesktopToolResult> => {
          workSignal.throwIfAborted();
          const request = {
            name: tool,
            arguments: args,
            threadId,
            turnId,
            callId,
          };
          const invoke = () => call(request, workSignal);
          const execute = () => (timing ? timing.run(invoke) : invoke());
          const result = await (deadline ? deadline.run(execute) : execute());
          workSignal.throwIfAborted();
          if (computer && result instanceof ComputerObservation) {
            const { result: output, confirm, omitted } = screenDelivery(result, request);
            omittedImage = omitted;
            if (confirm) observations.set(callId, { tool, result: output, confirm });
            return output;
          }
          if (clarify) {
            if (typeof result !== "string" || Buffer.byteLength(result) > MAX_CLARIFY_RESULT_BYTES)
              return unavailableDesktopTool;
            const text = boundedJson(JSON.parse(result), MAX_CLARIFY_RESULT_BYTES);
            return { success: true, contentItems: [{ type: "inputText", text }] };
          }
          return {
            success: true,
            contentItems: [{ type: "inputText", text: boundedJson(result, MAX_RESULT_BYTES) }],
          };
        })
        .catch((error: unknown): DesktopToolResult => {
          if (workSignal.aborted || !(error instanceof DesktopToolError))
            return unavailableDesktopTool;
          const text = desktopToolErrorMessage(error.code);
          if (text === undefined) return unavailableDesktopTool;
          return {
            success: false,
            contentItems: [{ type: "inputText", text }],
          };
        });
      // Keep the slot until even an uncooperative handler actually returns.
      void work.then(() => pending--);
      const result = untilAborted(work, workSignal, unavailableDesktopTool);
      if (deadline) void result.then(() => deadline.dispose());
      if (timing)
        void result.then((output) =>
          timing.result(
            workSignal.aborted ? "aborted" : output.success ? "returned" : "failed",
            Buffer.byteLength(output.contentItems[0].text),
            output.contentItems[1] ? 1 : 0,
            output.success && omittedImage,
          ),
        );
      calls.set(callId, { fingerprint, result, timing });
      return result;
    },
  };
}
