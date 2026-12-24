import { agentDeadlineMs } from "../../../shared/conversation/agentText.ts";
import { taskState, taskKey } from "./protocol.ts";
export { taskState, taskKey, type TaskState } from "./protocol.ts";
import {
  connectLocalPeer,
  InvalidReceipt,
  readReply,
  record,
  type LocalPeer,
} from "./localTransport.ts";
export function receipt(reply: Record<string, unknown>, modern: boolean) {
  if (modern && Object.hasOwn(reply, "message") === Object.hasOwn(reply, "task"))
    throw new InvalidReceipt();
  const message = modern ? reply.message : reply.kind === "message" ? reply : undefined;
  if (
    record(message) &&
    message.role === (modern ? "ROLE_AGENT" : "agent") &&
    Array.isArray(message.parts)
  )
    return { state: "message" as const, result: message };
  const result = modern ? reply.task : reply;
  if (!record(result) || (!modern && result.kind !== "task")) throw new InvalidReceipt();
  return { state: taskState(result.status, modern), taskId: taskKey(result.id), result };
}
/** @experimental Single, explicit non-streaming dispatch. */
export async function sendLocalAgentMessage({
  text,
  signal,
  ...peer
}: LocalPeer & { text: string; signal: AbortSignal }) {
  const owner = AbortSignal.any([signal, AbortSignal.timeout(agentDeadlineMs(text))]);
  const connection = await connectLocalPeer(peer, owner);
  return {
    card: connection.card,
    ...receipt(
      await readReply(await connection.send(text, owner, false), owner),
      connection.modern,
    ),
  };
}
