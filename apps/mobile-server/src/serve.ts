import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { createRelay } from "./relay.ts";
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'self'; connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'",
};
function authorized(req: Request, secret: string) {
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}
export function serveMobile(root: string, port: number, host: string, reader: string) {
  const key = /^[A-Za-z0-9_-]{32,128}$/;
  if (!host || !reader || !key.test(host) || !key.test(reader) || host === reader)
    throw new Error(
      "Set distinct, randomly generated MOBILE_HOST_TOKEN and MOBILE_READ_TOKEN (32–128 URL-safe characters).",
    );
  const relay = createRelay();
  let active: Bun.ServerWebSocket<undefined> | undefined;
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    maxRequestBodySize: 2048,
    async fetch(req, srv) {
      const path = new URL(req.url).pathname;
      const deny = (status: number) => new Response(null, { status, headers });
      if (req.method !== "GET") return deny(405);
      if (path === "/host") {
        if (req.headers.has("origin") || !authorized(req, host)) return deny(403);
        if (srv.upgrade(req)) return;
        return deny(426);
      }
      if (path === "/api/status") {
        if (!authorized(req, reader)) return deny(403);
        return Response.json(relay.view(), { headers });
      }
      if (path !== "/" && !/^\/assets\/[\w-]+\.(js|css)$/.test(path)) return deny(404);
      const file = Bun.file(join(root, path === "/" ? "index.html" : path.slice(1)));
      return (await file.exists()) ? new Response(file, { headers }) : deny(404);
    },
    websocket: {
      maxPayloadLength: 2048,
      open(ws) {
        const old = active;
        active = ws;
        relay.disconnect();
        old?.close(1000);
      },
      message(ws, raw) {
        if (ws !== active || typeof raw !== "string" || !relay.receive(raw))
          ws.close(1008, "Invalid status");
      },
      close(ws) {
        if (ws === active) {
          active = undefined;
          relay.disconnect();
        }
      },
    },
  });
}
