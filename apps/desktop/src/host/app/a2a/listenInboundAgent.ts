import { agentEnvelopeBytes } from "../../../shared/conversation/agentText.ts";
import { inboundPeers } from "./inboundPeers.ts";
import {
  inboundTasks,
  InboundFault,
  type InboundExecutor,
  type InboundTask,
} from "../../orchestration/delegation/inboundTasks.ts";
import { record } from "../../tools/a2a/protocol.ts";
import {
  inboundCard,
  outputMode,
  parseInput,
  snapshot,
  streamUpdates,
  validId,
} from "../../tools/a2a/server/messages.ts";
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const limit = agentEnvelopeBytes;
function denied(status: number) {
  return new Response(null, { status, headers });
}
function failure(id: unknown, code: number, message: string) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers });
}
function success(id: unknown, result: object) {
  return { jsonrpc: "2.0", id, result };
}
function stream(
  id: unknown,
  task: InboundTask,
  done: Promise<InboundTask>,
  owner: AbortController,
  authorized: () => boolean,
) {
  const bytes = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        function emit(result: object) {
          if (!authorized()) throw Error("Grant expired");
          controller.enqueue(bytes.encode(`data: ${JSON.stringify(success(id, result))}\n\n`));
        }
        // Observe rejection even if the grant expires before the first frame is emitted.
        const settled = done.catch(() => undefined);
        try {
          emit({ task: snapshot(task) });
          const final = await settled;
          if (!final || owner.signal.aborted || !authorized()) throw Error("Stream closed");
          if (task.state === "working") for (const update of streamUpdates(final)) emit(update);
          controller.close();
        } catch {
          controller.error(Error("Stream closed"));
        } finally {
          owner.abort();
        }
      },
      cancel() {
        owner.abort();
      },
    }),
    { headers: { ...headers, "Content-Type": "text/event-stream; charset=utf-8" } },
  );
}
type Options = {
  peers?: ReturnType<typeof inboundPeers>;
  current?: () => boolean;
  multiTurn?: boolean;
  changed?: () => void;
};
/** @experimental Local grants never survive a listener restart. */
export function createInboundHandler(
  execute: InboundExecutor,
  lifetime: AbortSignal,
  options: Options = {},
) {
  const peers = options.peers ?? inboundPeers(lifetime);
  const token = peers.token("default")!;
  const tasks = inboundTasks(execute, lifetime, options.multiTurn, options.changed);
  const current = () => !lifetime.aborted && (options.current?.() ?? true);
  let protocolRejections = 0;
  function rejectProtocol(id: unknown, code: number, message: string) {
    protocolRejections++;
    return failure(id, code, message);
  }
  function rejectHttp(status: number) {
    protocolRejections++;
    return denied(status);
  }
  async function handle(req: Request, port: number) {
    if (!current()) return denied(503);
    const host = `127.0.0.1:${port}`;
    const origin = `http://${host}/`;
    const url = new URL(req.url);
    if (
      req.headers.get("host") !== host ||
      url.origin + "/" !== origin ||
      req.headers.has("origin") ||
      url.search ||
      req.headers.has("forwarded") ||
      req.headers.has("x-forwarded-for")
    )
      return denied(403);
    const peer = peers.authenticate(req.headers.get("authorization") ?? "");
    if (!peer)
      return new Response(null, {
        status: 401,
        headers: { ...headers, "WWW-Authenticate": "Bearer" },
      });
    if (req.method === "GET" && url.pathname === "/.well-known/agent-card.json")
      return Response.json(inboundCard(origin), { headers });
    if (req.method !== "POST" || url.pathname !== "/") return denied(404);
    if (
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json" ||
      req.headers.has("content-encoding")
    )
      return rejectHttp(415);
    if (req.headers.has("a2a-version") && req.headers.get("a2a-version") !== "1.0")
      return rejectHttp(400);
    let body: unknown;
    try {
      const bytes = await req.arrayBuffer();
      if (bytes.byteLength > limit) return rejectHttp(413);
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return rejectProtocol(null, -32700, "Parse error");
    }
    if (
      !record(body) ||
      body.jsonrpc !== "2.0" ||
      !(validId(body.id) || Number.isSafeInteger(body.id)) ||
      typeof body.method !== "string"
    )
      return rejectProtocol(null, -32600, "Invalid request");
    const { id, method, params } = body;
    const invalid = () => rejectProtocol(id, -32602, "Invalid params");
    if (!record(params) || params.tenant !== undefined) return invalid();
    const authorized = () => current() && !peer.signal.aborted;
    const reply = (result: object) =>
      authorized() ? Response.json(success(id, result), { headers }) : denied(401);
    try {
      lifetime.throwIfAborted();
      req.signal.throwIfAborted();
      if (!authorized()) return denied(401);
      const signal = AbortSignal.any([req.signal, peer.signal]);
      const observe = (task: InboundTask) => {
        const observer = new AbortController();
        // Transport disconnect only detaches this observer. Reconnects reuse the
        // same task and its original execution deadline, never start another run.
        const done = tasks.wait(
          task.id,
          AbortSignal.any([signal, lifetime, observer.signal]),
          peer.id,
        );
        return stream(id, task, done, observer, authorized);
      };
      if (method === "SubscribeToTask") {
        if (!validId(params.id) || Object.keys(params).some((key) => key !== "id"))
          return invalid();
        const task = tasks.get(params.id, peer.id);
        if (task.state !== "working")
          return failure(id, -32004, "Cannot subscribe to a terminal task");
        return observe(task);
      }
      if (method === "GetTask" || method === "CancelTask") {
        if (!validId(params.id)) return invalid();
        const task =
          method === "GetTask" ? tasks.get(params.id, peer.id) : tasks.cancel(params.id, peer.id);
        return reply(snapshot(task));
      }
      if (method !== "SendMessage" && method !== "SendStreamingMessage")
        return rejectProtocol(id, -32601, "Method not found");
      const input = parseInput(params);
      const mode = outputMode(params.configuration);
      if (!input || mode === "invalid") return invalid();
      if (mode === "unsupported")
        return rejectProtocol(id, -32005, "Only text/plain output is supported");
      const task = tasks.submit(input.messageId, input.text, input.contextId, peer.id);
      if (method === "SendStreamingMessage") return observe(task);
      return reply({
        task: snapshot(input.immediate ? task : await tasks.wait(task.id, signal, peer.id)),
      });
    } catch (error) {
      if (error instanceof InboundFault) return failure(id, error.code, error.message);
      return failure(id, -32603, "Task unavailable");
    }
  }
  return {
    token,
    peers,
    revoke(this: void, id: string) {
      peers.revoke(id);
      tasks.revoke(id);
    },
    handle,
    protocolRejections: () => protocolRejections,
    activity: tasks.activity,
    cancel: tasks.cancel,
  };
}
export function listenInboundAgent(
  execute: InboundExecutor,
  lifetime: AbortSignal,
  options: Options = {},
) {
  lifetime.throwIfAborted();
  const owner = new AbortController();
  const endpoint = createInboundHandler(execute, owner.signal, options);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    maxRequestBodySize: limit,
    idleTimeout: 200, // Allow a 180 s long review to finish before the first response.
    fetch(req, srv) {
      return endpoint.handle(req, srv.port!);
    },
    error() {
      return denied(500);
    },
  });
  function close() {
    if (owner.signal.aborted) return;
    lifetime.removeEventListener("abort", close);
    owner.abort();
    void server.stop(true);
  }
  lifetime.addEventListener("abort", close, { once: true });
  return {
    address: `http://127.0.0.1:${server.port}/`,
    token: endpoint.token,
    revoke: endpoint.revoke,
    protocolRejections: endpoint.protocolRejections,
    activity: endpoint.activity,
    cancel: endpoint.cancel,
    close,
  };
}
