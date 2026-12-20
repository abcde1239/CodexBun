import {
  InvalidReceipt,
  readReply,
  type Continuation,
  type LocalConnection,
} from "./localTransport.ts";
import { receipt, taskKey } from "./localMessage.ts";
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
export async function checkLocalTask(
  connection: LocalConnection,
  taskId: string,
  action: "get" | "cancel" = "get",
): Promise<LocalOutcome> {
  const cancelRequested = action === "cancel";
  try {
    const task = await connection.query(action, taskId, AbortSignal.timeout(5000));
    const current = snapshot(task, connection.modern);
    if (!cancelRequested || current.turnEnded)
      return { ...current, confirmation: "query", cancelRequested };
  } catch {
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
  const owner = AbortSignal.any([stop, AbortSignal.timeout(90000)]);
  const { modern, card } = connection;
  let taskId: string | undefined = continuation?.taskId;
  function match(progress: RemoteProgress) {
    if (
      (continuation?.taskId && progress.taskId !== continuation.taskId) ||
      (continuation?.contextId &&
        progress.contextId &&
        progress.contextId !== continuation.contextId)
    )
      throw new InvalidReceipt();
  }
  try {
    const response = await connection.send(text, owner, card.streaming, continuation);
    if (!card.streaming) {
      const reply = receipt(await readReply(response), modern);
      if (reply.state === "message") {
        const direct = {
          state: "message" as const,
          contextId:
            reply.result.contextId === undefined ? undefined : taskKey(reply.result.contextId),
          text: agentText(reply.result, modern),
          turnEnded: true,
          confirmation: "reply" as const,
        };
        match(direct);
        return direct;
      }
      const current = snapshot(reply.result, modern);
      match(current);
      if (stop.aborted && stop.reason !== "detached" && !current.turnEnded)
        return checkLocalTask(connection, reply.taskId, "cancel");
      return { ...current, confirmation: "reply" };
    }
    const parse = createStreamReader(modern);
    for await (const frame of frames(response)) {
      const progress = parse(frame);
      match(progress);
      taskId = progress.taskId;
      if (progress.turnEnded) return { ...progress, confirmation: "reply" };
      onProgress(progress);
      owner.throwIfAborted();
    }
  } catch (error) {
    if (error instanceof InvalidReceipt) throw error;
  }
  if (taskId && stop.reason !== "detached")
    return checkLocalTask(connection, taskId, stop.aborted ? "cancel" : "get");
  return {
    state: "unknown",
    text: "",
    turnEnded: false,
    confirmation: "unconfirmed",
    cancelRequested: stop.aborted,
  };
}
