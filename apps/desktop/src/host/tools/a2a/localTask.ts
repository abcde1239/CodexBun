import { agentDeadlineMs, fitsAgentText } from "../../../shared/conversation/agentText.ts";
import {
  InvalidReceipt,
  readReply,
  type Continuation,
  type LocalConnection,
} from "./localTransport.ts";
import { receipt, taskKey, taskState } from "./localMessage.ts";
import {
  agentText,
  createStreamReader,
  frames,
  snapshot,
  type RemoteProgress,
} from "./localStream.ts";

export type LocalOutcome = RemoteProgress & {
  confirmation: "reply" | "query" | "unconfirmed";
  cancelRequested?: boolean;
};
const recoveryTimeoutMs = 5000;

export async function checkLocalTask(
  connection: LocalConnection,
  taskId: string,
  action: "get" | "cancel" = "get",
  signal?: AbortSignal,
): Promise<LocalOutcome> {
  const cancelRequested = action === "cancel";
  try {
    const timeout = AbortSignal.timeout(recoveryTimeoutMs);
    const owner = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const task = await connection.query(action, taskId, owner);
    const current = snapshot(task, connection.modern);
    if (!cancelRequested || current.turnEnded)
      return { ...current, confirmation: "query", cancelRequested };
  } catch (error) {
    // A contradictory receipt is not a transient transport failure. The owner must
    // invalidate any continuation and require a fresh matching observation.
    if (error instanceof InvalidReceipt) throw error;
    /* Cancellation is not proof that the remote task stopped. */
  }
  if (cancelRequested) return { ...(await checkLocalTask(connection, taskId)), cancelRequested };
  return { taskId, state: "unknown", turnEnded: false, text: "", confirmation: "unconfirmed" };
}
/** No resend, including after a stream that ended before the first task id. */
export async function runLocalTask(
  connection: LocalConnection,
  text: string,
  stop: AbortSignal,
  onProgress: (value: RemoteProgress) => void,
  continuation?: Continuation,
): Promise<LocalOutcome> {
  stop.throwIfAborted();
  const owner = AbortSignal.any([stop, AbortSignal.timeout(agentDeadlineMs(text))]);
  const { modern, card } = connection;
  let taskId: string | undefined = continuation?.taskId;
  let contextId = continuation?.contextId;
  function match(progress: Pick<RemoteProgress, "taskId" | "contextId">) {
    if (
      (taskId && progress.taskId !== taskId) ||
      (contextId && progress.contextId && progress.contextId !== contextId) ||
      (progress.taskId && continuation?.referenceTaskIds?.includes(progress.taskId))
    )
      throw new InvalidReceipt();
    taskId ??= progress.taskId;
    contextId ??= progress.contextId;
  }
  async function observe(
    response: Awaited<ReturnType<LocalConnection["send"]>>,
    signal: AbortSignal,
    onInitialTask?: () => void,
  ): Promise<LocalOutcome | undefined> {
    const parse = createStreamReader(modern);
    let first = true;
    for await (const frame of frames(response, signal)) {
      if (first && onInitialTask && !Object.hasOwn(frame, "task")) throw new InvalidReceipt();
      const progress = parse(frame);
      match(progress);
      if (first) onInitialTask?.();
      first = false;
      if (progress.turnEnded) return { ...progress, confirmation: "reply" };
      onProgress(progress);
      signal.throwIfAborted();
    }
  }
  let resumedText: RemoteProgress | undefined;
  async function observeLegacyRecovery(
    response: Awaited<ReturnType<LocalConnection["subscribe"]>>,
    signal: AbortSignal,
    connected: () => void,
  ) {
    // 0.3 has no replay guarantee. Only a matching initial snapshot establishes
    // a baseline. Never splice in pre-disconnect data or trust an orphan delta.
    let first = true;
    let parse: ReturnType<typeof createStreamReader> | undefined;
    for await (const frame of frames(response, signal)) {
      const { kind } = frame;
      if (kind !== "task" && kind !== "status-update" && kind !== "artifact-update")
        throw new InvalidReceipt();
      match({
        taskId: taskKey(kind === "task" ? frame.id : frame.taskId),
        contextId: frame.contextId === undefined ? undefined : taskKey(frame.contextId),
      });
      if (first && kind === "task" && contextId && frame.contextId === contextId) {
        parse = createStreamReader(false);
        connected();
      }
      first = false;
      // Artifacts are authoritative only on the final task read. A legacy peer
      // can emit plain answer text exclusively in its live status messages.
      if (kind === "artifact-update" || (Array.isArray(frame.artifacts) && frame.artifacts.length))
        parse = undefined;
      if (parse) {
        const candidate = parse(frame);
        if (candidate.turnEnded && candidate.text.trim()) resumedText = candidate;
      }
      if (kind === "artifact-update") continue;
      const state = taskState(frame.status, false);
      if (kind === "status-update" && frame.final === true) return;
      if (state === "submitted" || state === "working" || state === "unknown") continue;
      if (kind === "task" || (state !== "input-required" && state !== "auth-required")) return;
    }
  }
  async function check(id: string, action: "get" | "cancel", signal?: AbortSignal) {
    const result = await checkLocalTask(connection, id, action, signal);
    match(result);
    return result;
  }
  try {
    const response = await connection.send(
      text,
      owner,
      card.streaming,
      continuation,
      connection.card.acceptedOutputModes ?? [],
    );
    if (!card.streaming) {
      const reply = receipt(await readReply(response, owner), modern);
      if (reply.state === "message") {
        const direct = {
          state: "message" as const,
          contextId:
            reply.result.contextId === undefined ? undefined : taskKey(reply.result.contextId),
          text: agentText(reply.result, modern),
          turnEnded: true,
          confirmation: "reply" as const,
        };
        if (!fitsAgentText(direct.text)) throw new InvalidReceipt();
        match(direct);
        return direct;
      }
      const current = snapshot(reply.result, modern);
      match(current);
      if (stop.aborted && stop.reason !== "detached" && !current.turnEnded)
        return check(reply.taskId, "cancel");
      return { ...current, confirmation: "reply" };
    }
    const result = await observe(response, owner);
    if (result) return result;
  } catch (error) {
    if (error instanceof InvalidReceipt) throw error;
  }
  if (taskId && stop.reason !== "detached") {
    if (card.streaming && !owner.aborted) {
      const handshake = new AbortController();
      const timer = setTimeout(() => handshake.abort(), recoveryTimeoutMs);
      const recovery = AbortSignal.any([owner, handshake.signal]);
      try {
        // Legacy peers need not backfill what happened before resubscription.
        if (!modern) {
          const checked = await check(taskId, "get", recovery);
          if (checked.turnEnded && !stop.aborted) return checked;
        }
        const subscription = await connection.subscribe(taskId, recovery);
        if (modern) {
          // Once 1.0 has a verified snapshot, keep observing under the original owner deadline.
          const resumed = await observe(subscription, recovery, () => clearTimeout(timer));
          if (resumed) return resumed;
        } else {
          await observeLegacyRecovery(subscription, recovery, () => clearTimeout(timer));
        }
      } catch (error) {
        if (error instanceof InvalidReceipt) throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!stop.aborted) {
      const checked = await check(taskId, "get", stop);
      if (
        !stop.aborted &&
        resumedText &&
        !checked.text.trim() &&
        checked.contextId === resumedText.contextId &&
        checked.state === resumedText.state &&
        (checked.state === "completed" || checked.state === "input-required")
      ) {
        return { ...checked, text: resumedText.text, partial: true };
      }
      if (!stop.aborted || checked.turnEnded) return checked;
    }
    if (stop.reason !== "detached") return check(taskId, "cancel");
  }
  return {
    state: "unknown",
    text: "",
    turnEnded: false,
    confirmation: "unconfirmed",
    cancelRequested: stop.aborted,
  };
}
