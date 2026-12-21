import { computerApprovalVersionFromHeaders } from "@codexbun/mobile-protocol/computerApproval";
import {
  isChatOptions,
  isOp,
  isPrompt,
  mobileChatRequestMaxBytes,
  attachmentChunkChars,
  mobileChatTextRequestMaxBytes,
} from "@codexbun/mobile-protocol/chats";
import {
  compatibleRevision,
  presenceSocketPath,
  protocolHeader,
  protocolRange,
  websocketProbeHeader,
} from "@codexbun/mobile-protocol/pairing";
import type { sharedChats } from "../chats/shares.ts";
import type { pairing } from "../pairing/session.ts";
type WatchHost = ReturnType<typeof pairing>["watchHost"];
type Chats = ReturnType<typeof sharedChats>;
type Grant = NonNullable<ReturnType<Chats["live"]>>;
type SocketData =
  | { probe: true }
  | { presence: NonNullable<ReturnType<WatchHost>>; detach?: () => void }
  | {
      grant: Grant;
      abort: AbortController;
      started: boolean;
      heartbeat: boolean;
      pulse?: ReturnType<typeof setInterval>;
      drained?: () => void;
      detach?: () => void;
      timer?: ReturnType<typeof setTimeout>;
    };
export function serveChats(
  port: number,
  origin: string | (() => string | null),
  chats: Chats,
  http: (req: Request) => Promise<Response>,
  watchHost?: WatchHost,
  probeInstance?: () => string,
  lan?: { hostname: string; tls: { cert: string; key: string } },
) {
  return Bun.serve({
    port,
    ...(lan ?? { hostname: "127.0.0.1" }),
    maxRequestBodySize: mobileChatRequestMaxBytes,
    fetch(req, srv) {
      const publicOrigin = typeof origin === "function" ? origin() : origin;
      if (!publicOrigin) return new Response(null, { status: 503 });
      const url = new URL(req.url),
        m = /^\/v1\/threads\/([\da-f-]{36})\/live$/.exec(url.pathname);
      const presence = url.pathname === presenceSocketPath;
      if (presence && req.headers.has(websocketProbeHeader)) {
        if (
          !probeInstance ||
          req.method !== "GET" ||
          url.search ||
          req.headers.get(websocketProbeHeader) !== "1" ||
          req.headers.has("authorization") ||
          req.headers.has("cookie") ||
          req.headers.has("origin")
        )
          return new Response(null, { status: 403 });
        // The probe owns no presence or chat slot and closes immediately.
        if (
          !srv.upgrade(req, {
            data: { probe: true },
            headers: { "X-CodexBun-Instance": probeInstance() },
          })
        )
          return new Response(null, { status: 426 });
        return;
      }
      if (!m && !presence) {
        const message =
          req.method === "POST" && /^\/v1\/threads\/[\da-f-]{36}\/messages$/.test(url.pathname);
        const bodyLimit =
          req.method === "POST" &&
          /^\/v1\/threads\/[\da-f-]{36}\/attachment-chunks$/.test(url.pathname)
            ? attachmentChunkChars + 8192
            : req.method === "POST" &&
                /^\/v1\/threads\/[\da-f-]{36}\/operations\/[A-Za-z0-9_-]{16,64}$/.test(url.pathname)
              ? mobileChatTextRequestMaxBytes
              : 16384;
        if (!message && Number(req.headers.get("content-length")) > bodyLimit)
          return new Response(null, { status: 413 });
        if (
          req.method === "GET" &&
          (url.pathname === "/v1/catalog" ||
            /^\/v1\/(?:threads\/[\da-f-]{36}\/)?resources\//.test(url.pathname))
        )
          srv.timeout(req, 38);
        else if (req.method === "POST" && url.pathname.endsWith("/resource-browse"))
          srv.timeout(req, 38);
        else if (
          req.method === "POST" &&
          /^\/v1\/threads\/[\da-f-]{36}\/file-search$/.test(url.pathname)
        )
          srv.timeout(req, 17);
        else if (req.method === "POST" && /^\/v1\/projects(\/|$)/.test(url.pathname))
          srv.timeout(req, 18);
        else if (req.method === "GET" && /^\/v1\/(projects|threads)\//.test(url.pathname))
          srv.timeout(req, 17);
        else if (message) srv.timeout(req, 65);
        if (message || !req.body || req.headers.has("content-length")) return http(req);
        let bytes = 0;
        const body = req.body.pipeThrough(
          new TransformStream({
            transform(chunk: Uint8Array, controller) {
              bytes += chunk.byteLength;
              if (bytes > bodyLimit) controller.error(new Error("Request body too large"));
              else controller.enqueue(chunk);
            },
          }),
        );
        return http(new Request(req, { method: req.method, body }));
      }
      const auth = req.headers.get("authorization") ?? "",
        from = req.headers.get("origin");
      if (
        req.method !== "GET" ||
        url.search ||
        (from !== null && from !== publicOrigin) ||
        !auth.startsWith("Bearer ")
      )
        return new Response(null, { status: 403 });
      if (compatibleRevision(req.headers.get(protocolHeader)) === null)
        return new Response(null, { status: 426, headers: { [protocolHeader]: protocolRange } });
      if (presence) {
        const grant = watchHost?.(auth.slice(7));
        if (!grant) return new Response(null, { status: 403 });
        if (srv.pendingWebSockets >= 8) return new Response(null, { status: 429 });
        if (!srv.upgrade(req, { data: { presence: grant } }))
          return new Response(null, { status: 426 });
        return;
      }
      const grant = chats.live(
        auth.slice(7),
        m![1],
        computerApprovalVersionFromHeaders(req.headers),
      );
      if (!grant) return new Response(null, { status: 403 });
      if (srv.pendingWebSockets >= 8) return new Response(null, { status: 429 });
      const heartbeat = req.headers.get("x-codexbun-heartbeat") === "1";
      if (
        !srv.upgrade(req, {
          data: { grant, abort: new AbortController(), started: false, heartbeat },
        })
      )
        return new Response(null, { status: 426 });
    },
    websocket: {
      data: {} as SocketData,
      sendPings: true,
      idleTimeout: 120,
      maxPayloadLength: mobileChatTextRequestMaxBytes,
      backpressureLimit: 131072,
      closeOnBackpressureLimit: true,
      open(ws) {
        const d = ws.data;
        if ("probe" in d) {
          ws.close(1000);
          return;
        }
        if ("presence" in d) {
          d.detach = d.presence.attach(() => ws.close(1008));
          if (!d.detach) ws.close(1008);
          else ws.send(JSON.stringify({ host: d.presence.host }));
          return;
        }
        if (!d.grant.authorized()) {
          ws.close(1008);
          return;
        }
        d.detach = d.grant.attach(() => {
          d.abort.abort();
          ws.close(1008);
        });
        d.timer = setTimeout(() => ws.close(1008), 10000);
      },
      async message(ws, raw) {
        const d = ws.data;
        if ("probe" in d || "presence" in d || d.started || typeof raw !== "string") {
          ws.close(1008);
          return;
        }
        d.started = true;
        clearTimeout(d.timer);
        try {
          const v = JSON.parse(raw);
          if (
            !isOp(v?.op) ||
            !(
              (v.type === "watch" && Object.keys(v).length === 2) ||
              (v.type === "send" &&
                isPrompt(v.text) &&
                (Object.keys(v).length === 3 ||
                  (Object.keys(v).length === 4 &&
                    isChatOptions(v.options) &&
                    v.options.attachments === undefined)))
            )
          ) {
            ws.close(1008);
            return;
          }
          await d.grant.run(
            v.op,
            v.text,
            d.abort.signal,
            async (p) => {
              const firstPending = d.heartbeat && !d.pulse && p.status === "pending";
              const sent = ws.send(JSON.stringify(firstPending ? { ...p, heartbeat: true } : p));
              if (sent === 0) throw Error();
              if (sent === -1) {
                // Bun queued the frame. Wait before reading more or closing after a final frame.
                const ready = Promise.withResolvers<void>();
                d.drained = () => ready.resolve();
                const signal = d.abort.signal;
                const abort = () => ready.reject(new Error("stream closed"));
                signal.addEventListener("abort", abort, { once: true });
                const timeout = setTimeout(abort, 30000);
                try {
                  signal.throwIfAborted();
                  await ready.promise;
                  signal.throwIfAborted();
                } finally {
                  clearTimeout(timeout);
                  signal.removeEventListener("abort", abort);
                  delete d.drained;
                }
              }
              if (firstPending) {
                d.pulse = setInterval(() => {
                  if (d.abort.signal.aborted || !d.grant.authorized()) ws.close(1008);
                  else if (!d.drained && ws.send('"heartbeat"') === 0) ws.close(1011);
                }, 25000);
              }
            },
            v.options,
          );
          if (!d.abort.signal.aborted) ws.close(1000);
        } catch (e) {
          if (!d.abort.signal.aborted)
            ws.close(e instanceof Error && e.message === "rejected" ? 1008 : 1011);
        }
      },
      drain(ws) {
        if (!("probe" in ws.data) && !("presence" in ws.data) && ws.getBufferedAmount() === 0)
          ws.data.drained?.();
      },
      close(ws) {
        if ("probe" in ws.data) return;
        if (!("presence" in ws.data)) {
          clearTimeout(ws.data.timer);
          clearInterval(ws.data.pulse);
          ws.data.abort.abort();
        }
        ws.data.detach?.();
      },
    },
  });
}
