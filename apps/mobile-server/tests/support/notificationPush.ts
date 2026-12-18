import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import {
  notificationPushPath,
  notificationWake,
  type ResponseFeed,
} from "@codexbun/mobile-protocol/notifications";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";
import { pairingApi } from "../../src/phone/http.ts";
import { digest, pairing } from "../../src/pairing/session.ts";
import { catalogGrant } from "../../src/pairing/catalogGrant.ts";
import { expoWakeSender, notificationPush } from "../../src/push.ts";

const db = new Database(":memory:");
const grants = catalogGrant(db);
const instance = crypto.randomUUID();
const newToken = "ExpoPushToken[" + "b".repeat(22) + "]";
const deliveries: unknown[] = [];
let providerReply = { status: "ok", id: "synthetic-ticket" } as object;
const provider = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    assert.equal(req.method, "POST");
    assert.equal(req.headers.has("authorization"), false);
    deliveries.push(await req.json());
    return Response.json({ data: providerReply });
  },
});

let feed: ResponseFeed = { instance, latest: 2, events: [{ sequence: 2, status: "completed" }] };
let beforeRead: (() => void) | undefined;
let time = 0;
const push = notificationPush(
  db,
  grants.get,
  grants.active,
  async () => {
    beforeRead?.();
    return feed;
  },
  expoWakeSender(provider.url.href),
  () => time,
);
const session = pairing("Fixture", "https://example.test", {
  get: grants.get,
  set(hash) {
    grants.set(hash);
    push.invalidate(true);
  },
  clear() {
    grants.clear();
    push.invalidate(true);
  },
});
const handle = pairingApi(
  session,
  () => {},
  Date.now,
  (req, bearer) => push.http(req, digest(bearer)),
);
function bind() {
  const claim = session.claim(session.invite().invite)!;
  session.approve(claim.short);
  const paired = session.poll(claim.ticket);
  assert(paired?.status === "bound");
  return paired.token;
}
function api(bearer: string, body?: object) {
  return handle(
    new Request("https://example.test" + notificationPushPath, {
      method: body ? "POST" : "GET",
      headers: {
        [protocolHeader]: protocolRange,
        Authorization: "Bearer " + bearer,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    }),
  );
}
async function status(bearer: string, body?: object) {
  const reply = await api(bearer, body);
  assert.equal(reply.status, 200);
  return ((await reply.json()) as { status: string }).status;
}

try {
  const device = bind();
  const token = "ExponentPushToken[" + "a".repeat(22) + "]";
  assert.equal((await api("a".repeat(43), { token })).status, 403);
  assert.equal((await api(device, { token: "invalid" })).status, 400);
  assert.equal(await status(device, { token }), "registered");
  await push.tick();
  assert.equal(deliveries.length, 0);
  feed = {
    instance,
    latest: 4,
    events: [
      { sequence: 3, status: "completed" },
      { sequence: 4, status: "commandApproval" },
    ],
  };
  await Promise.all([push.tick(), push.tick()]);
  await push.tick();
  assert.deepEqual(deliveries, [
    { to: token, priority: "high", ttl: 60, data: { kind: notificationWake } },
  ]);
  assert.equal(await status(device), "accepted");

  assert.equal(await status(device, { token: newToken }), "registered");
  feed = { instance, latest: 5, events: [{ sequence: 5, status: "fileApproval" }] };
  providerReply = { status: "error" };
  await push.tick();
  await push.tick();
  assert.equal(deliveries.length, 2);
  assert.equal(await status(device), "provider-error");
  time += 2000;
  providerReply = { status: "ok", id: "synthetic-ticket-2" };
  await push.tick();
  assert.deepEqual(deliveries.at(-1), {
    to: newToken,
    priority: "high",
    ttl: 60,
    data: { kind: notificationWake },
  });

  feed = { instance, latest: 6, events: [{ sequence: 6, status: "completed" }] };
  beforeRead = () => {
    grants.enable(false);
    push.invalidate(true);
  };
  await push.tick();
  assert.equal(deliveries.length, 3);
  assert.equal((await api(device, { token })).status, 403);
  assert.equal(await status(device, { token: null }), "unregistered");
  beforeRead = undefined;
  grants.enable(true);
  assert.equal(await status(device, { token: newToken }), "registered");
  feed = { instance, latest: 7, events: [{ sequence: 7, status: "completed" }] };
  providerReply = { status: "error", details: { error: "DeviceNotRegistered" } };
  await push.tick();
  assert.equal(await status(device), "unregistered");
  assert.equal(await status(device, { token }), "registered");
  const replacement = bind();
  assert.equal((await api(device, { token })).status, 403);
  assert.equal(await status(replacement), "unregistered");
  session.revoke();
  assert.equal((await api(replacement)).status, 403);
  await push.tick();
  assert.equal(deliveries.length, 4);

  const returning = bind();
  assert.equal(await status(returning, { token }), "registered");
  providerReply = { status: "ok", id: "synthetic-ticket-3" };
  for (const status of ["question", "failed", "interrupted", "unknown"] as const) {
    const sequence = feed.latest + 1;
    feed = { instance, latest: sequence, events: [{ sequence, status }] };
    const before: number = deliveries.length;
    await push.tick();
    await push.tick();
    assert.equal(deliveries.length, before + 1, `expected one wake for ${status}`);
  }
} finally {
  await provider.stop(true);
  db.close();
}
