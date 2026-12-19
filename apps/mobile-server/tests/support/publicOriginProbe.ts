import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { createServer, type TLSSocket } from "node:tls";
import { presenceSocketPath, websocketProbeHeader } from "@codexbun/mobile-protocol/pairing";
import { probePublicOrigin } from "../../src/connectivity/publicOrigin.ts";
import { serveChats } from "../../src/phone/socket.ts";
import { pairing } from "../../src/pairing/session.ts";
import { pairingApi } from "../../src/phone/http.ts";

// The parent creates the loopback identity and supplies its trust anchor at subprocess startup.
const [certPath, keyPath] = process.argv.slice(2);
assert(certPath && keyPath, "Expected temporary loopback certificate and key paths");
const cert = readFileSync(certPath);
const key = readFileSync(keyPath);
const session = pairing("Synthetic host", "https://client.example.test", {
  get: () => undefined,
  set() {},
  clear() {},
});
const api = pairingApi(session, () => {});
let wantedInstance = session.instanceId;
let grantLookups = 0;
const phone = serveChats(
  0,
  "https://client.example.test",
  {} as Parameters<typeof serveChats>[2],
  api,
  () => {
    grantLookups++;
    return undefined;
  },
  () => wantedInstance,
);
const redirectTarget = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  tls: { cert, key },
  fetch() {
    redirectHits++;
    return new Response(null, { status: 500 });
  },
});
let redirectHits = 0;
let forwarded = 0;
let removed = 0;
let head = 0;
let mode:
  | "forward"
  | "stripped-upgrade"
  | "redirect"
  | "forged"
  | "slow-upgrade"
  | "stall"
  | "slow-head-stalled-upgrade"
  | "stall-head"
  | "wrong-head"
  | "redirect-head" = "forward";
const sockets = new Set<TLSSocket>();
const upstreams = new Set<Socket>();
const edge = createServer({ cert, key }, (socket) => {
  sockets.add(socket);
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => socket.destroy());
  let raw = "";
  function onChunk(chunk: Buffer) {
    raw += chunk.toString("latin1");
    if (!raw.includes("\r\n\r\n")) return;
    socket.off("data", onChunk);
    const [line, ...headers] = raw.split("\r\n");
    const upgrade = line.startsWith(`GET ${presenceSocketPath} `);
    if (!upgrade) {
      assert.equal(line, "HEAD /v1/health HTTP/1.1");
      head++;
      // Keep each test request observable even when the HEAD client uses a pool.
      raw = raw.replace(/^connection:[^\r\n]*\r\n/gim, "");
      raw = raw.replace("\r\n\r\n", "\r\nConnection: close\r\n\r\n");
    }
    for (const header of headers)
      assert.doesNotMatch(header, /^(?:authorization|proxy-authorization|cookie|origin|referer):/i);
    if (upgrade) {
      assert.match(raw, /^connection:\s*upgrade\r?$/im);
      assert.match(raw, /^upgrade:\s*websocket\r?$/im);
      assert.match(raw, new RegExp(`^${websocketProbeHeader}:\\s*1\\r?$`, "im"));
      assert.match(raw, /^sec-websocket-version:\s*13\r?$/im);
      assert.match(raw, /^sec-websocket-key:\s*[A-Za-z0-9+/]{22}==\r?$/im);
      if (mode === "stall" || mode === "slow-head-stalled-upgrade") return;
      if (mode === "forged") {
        const nonce = /^sec-websocket-key:\s*([^\r\n]+)/im.exec(raw)![1].trim();
        const correct = createHash("sha1")
          .update(nonce + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
          .digest("base64");
        socket.end(
          `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ${correct.replace(/^./, "!")}\r\nX-CodexBun-Instance: ${session.instanceId}\r\n\r\n`,
        );
        return;
      }
      if (mode === "stripped-upgrade") {
        removed++;
        raw = raw.replace(/^(?:connection|upgrade):[^\r\n]*\r\n/gim, "");
      } else forwarded++;
    }
    if ((upgrade && mode === "redirect") || (!upgrade && mode === "redirect-head")) {
      socket.end(
        `HTTP/1.1 302 Found\r\nLocation: ${redirectTarget.url.origin}/should-not-follow\r\nContent-Length: 0\r\n\r\n`,
      );
      return;
    }
    if (!upgrade && mode === "wrong-head") {
      socket.end("HTTP/1.1 204 No Content\r\nX-CodexBun-Instance: wrong\r\n\r\n");
      return;
    }
    if (!upgrade && mode === "stall-head") return;
    const forward = () => {
      const upstream = connect({ host: "127.0.0.1", port: phone.port! });
      upstreams.add(upstream);
      upstream.on("close", () => upstreams.delete(upstream));
      upstream.on("error", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
      upstream.write(raw);
      upstream.pipe(socket);
      socket.pipe(upstream);
    };
    const delay =
      upgrade && mode === "slow-upgrade"
        ? 1500
        : !upgrade && mode === "slow-head-stalled-upgrade"
          ? 2550
          : 0;
    if (delay) {
      const timer = setTimeout(forward, delay);
      socket.once("close", () => clearTimeout(timer));
    } else forward();
  }
  socket.on("data", onChunk);
});
await new Promise<void>((resolve, reject) => {
  edge.once("error", reject);
  edge.listen(0, "127.0.0.1", resolve);
});
try {
  const bound = edge.address();
  assert(bound && typeof bound === "object");
  const origin = `https://127.0.0.1:${bound.port}`;
  const probe = () => probePublicOrigin(origin, session.instanceId);
  assert.equal(
    await probe(),
    "reachable",
    "actual Bun HTTPS/101 path through the live phone listener",
  );
  assert.equal(forwarded, 1);
  assert.equal(
    grantLookups,
    0,
    "handshake probe never enters phone authorization or binds presence",
  );

  wantedInstance = randomUUID();
  assert.equal(await probe(), "websocketUnavailable");
  wantedInstance = session.instanceId;
  for (const kind of ["stripped-upgrade", "redirect", "forged"] as const) {
    mode = kind;
    assert.equal(await probe(), "websocketUnavailable", kind);
  }
  mode = "slow-upgrade";
  assert.equal(await probe(), "reachable", "a 1500 ms Upgrade fits the budget");
  for (const [kind, status, min, max] of [
    ["stall", "websocketTimeout", 2750, 3950],
    ["slow-head-stalled-upgrade", "websocketTimeout", 4050, 5200],
    ["stall-head", "unreachable", 2750, 3950],
  ] as const) {
    mode = kind;
    const started = performance.now();
    assert.equal(await probe(), status, kind);
    const elapsed = performance.now() - started;
    assert(elapsed >= min && elapsed < max, `${kind}: deadline elapsed ${elapsed.toFixed(0)} ms`);
  }
  assert.equal(removed, 1);
  const before = forwarded;
  for (const kind of ["wrong-head", "redirect-head"] as const) {
    mode = kind;
    assert.equal(await probe(), "unexpected", kind);
  }
  assert.equal(forwarded, before);
  assert.equal(head, 11);
  assert.equal(redirectHits, 0);
} finally {
  for (const socket of sockets) socket.destroy();
  for (const socket of upstreams) socket.destroy();
  edge.close();
  await Promise.all([phone.stop(true), redirectTarget.stop(true)]);
}
