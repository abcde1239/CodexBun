import { fitsAgentText } from "../../../shared/conversation/agentText.ts";
import { record, InvalidReceipt } from "./protocol.ts";
export { record, InvalidReceipt } from "./protocol.ts";
import { randomUUID } from "node:crypto";
import { inspectAgentCard } from "./agentCard.ts";

export type LocalPeer = ({ port: number; ipv4?: boolean } | { address: string }) & {
  bearer: string;
};
export type Continuation =
  | { taskId: string; contextId?: string; referenceTaskIds?: never }
  | { taskId?: never; contextId: string; referenceTaskIds?: readonly string[] };
export function peerOrigin(input: string) {
  if (
    typeof input !== "string" ||
    input.length > 512 ||
    !/^https?:\/\/[^\s@?#\\/]+\/?$/i.test(input)
  )
    throw Error("Invalid agent origin");
  const url = new URL(input);
  if (
    url.protocol !== "https:" &&
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):[0-9]+\/?$/i.test(input)
  )
    throw Error("HTTPS required");
  return url.origin + "/";
}
export async function* chunks(response: Response, limit: number, signal?: AbortSignal) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw Error(`A2A HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) {
        yield decoder.decode();
        return;
      }
      limit -= value.byteLength;
      if (limit < 0) throw new InvalidReceipt();
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
  }
}
async function bounded(response: Response, limit: number, signal?: AbortSignal) {
  let text = "";
  for await (const chunk of chunks(response, limit, signal)) text += chunk;
  return text;
}
export function unwrap(raw: string, id: string) {
  let reply: unknown;
  try {
    reply = JSON.parse(raw);
  } catch {
    throw new InvalidReceipt();
  }
  if (
    !record(reply) ||
    reply.jsonrpc !== "2.0" ||
    reply.id !== id ||
    "error" in reply ||
    !record(reply.result)
  )
    throw new InvalidReceipt();
  return reply.result;
}
export async function connectLocalPeer(peer: LocalPeer, signal: AbortSignal) {
  const { bearer } = peer;
  if (!/^[!-~]{1,2048}$/.test(bearer)) throw Error("Invalid local A2A request");
  if ("port" in peer && (!Number.isInteger(peer.port) || peer.port < 1 || peer.port > 65535))
    throw Error("Invalid local A2A request");
  const origin = peerOrigin(
    "address" in peer
      ? peer.address
      : `http://${peer.ipv4 ? "127.0.0.1" : "localhost"}:${peer.port}/`,
  );
  const source = `${origin}.well-known/agent-card.json`;
  const headers = { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" };
  signal.throwIfAborted();
  const inspected = inspectAgentCard(
    await bounded(await fetch(source, { headers, redirect: "error", signal }), 65536, signal),
    { trustedSourceUrl: source, allowLoopbackHttp: true },
  );
  if (inspected.status !== "compatible" || inspected.endpoint !== origin)
    throw Error("Unexpected local A2A interface");
  const card = inspected;
  const { tenant } = card;
  const modern = card.protocol === "1.0";
  async function rpc(method: string, params: object, owner: AbortSignal, stream = false) {
    owner.throwIfAborted();
    const id = randomUUID();
    const response = await fetch(origin, {
      method: "POST",
      signal: owner,
      redirect: "error",
      headers: {
        ...headers,
        Accept: stream ? "text/event-stream" : "application/json",
        ...(modern ? { "A2A-Version": "1.0" } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: { ...(tenant ? { tenant } : {}), ...params },
      }),
    });
    return { id, response };
  }
  async function query(action: "get" | "cancel", id: string, owner: AbortSignal) {
    const method = modern ? (action === "get" ? "GetTask" : "CancelTask") : `tasks/${action}`;
    const result = await readReply(
      await rpc(method, { id, ...(action === "get" ? { historyLength: 4 } : {}) }, owner),
      owner,
    );
    if (result.id !== id) throw new InvalidReceipt();
    return result;
  }
  async function subscribe(id: string, owner: AbortSignal) {
    const reply = await rpc(modern ? "SubscribeToTask" : "tasks/resubscribe", { id }, owner, true);
    const { response } = reply;
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";")[0].trim() !== "text/event-stream"
    ) {
      // Legacy or unsupported peers may return a JSON-RPC error instead of an SSE stream.
      await response.body?.cancel();
      throw Error("A2A subscription unavailable");
    }
    return reply;
  }
  function send(
    text: string,
    owner: AbortSignal,
    stream: boolean,
    continuation?: Continuation,
    modes: string[] | undefined = card.acceptedOutputModes,
  ) {
    if (!text.trim() || !fitsAgentText(text)) throw Error("Invalid local A2A request");
    const messageId = randomUUID();
    return rpc(
      modern
        ? stream
          ? "SendStreamingMessage"
          : "SendMessage"
        : stream
          ? "message/stream"
          : "message/send",
      {
        message: modern
          ? { ...continuation, messageId, role: "ROLE_USER", parts: [{ text }] }
          : {
              ...continuation,
              kind: "message",
              messageId,
              role: "user",
              parts: [{ kind: "text", text }],
            },
        configuration: {
          ...(modern ? { returnImmediately: false } : { blocking: !stream }),
          historyLength: 4,
          ...(modes?.length && { acceptedOutputModes: modes }),
        },
      },
      owner,
      stream,
    );
  }
  return { card, modern, query, send, subscribe };
}
export type LocalConnection = Awaited<ReturnType<typeof connectLocalPeer>>;
export async function readReply(
  { id, response }: { id: string; response: Response },
  signal?: AbortSignal,
) {
  return unwrap(await bounded(response, 1024 * 1024, signal), id);
}
