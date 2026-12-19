import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { pairingAdmin } from "../../src/pairing/admin.ts";
import { pairingApi } from "../../src/phone/http.ts";
import { catalogGrant } from "../../src/pairing/catalogGrant.ts";
import { digest, pairing } from "../../src/pairing/session.ts";
import { inviteSvg } from "../../src/pairing/qr.ts";
import { createMobilePairingControl } from "../../../desktop/src/host/app/mobile/pairingControl.ts";

const db = new Database(":memory:");
const grants = catalogGrant(db);
const origin = "https://example.test";
grants.selectOrigin(origin);
let time = 10000;
const session = pairing("Test PC", origin, grants, () => time);
// Observe the invitation passed to the QR encoder, without a project or workspace fixture.
let offer: ReturnType<typeof session.invite>;
const observed = { ...session, invite: () => (offer = session.invite()) };
const key = "b".repeat(64);
let upstreamStatus = 204;
let wrongInstance = false;
let probeCount = 0;
let upgradeCount = 0;
let delayUpgrade: ((signal: AbortSignal) => Promise<boolean>) | undefined;
const localOrigin = "http://127.0.0.1:3790";
let savedOrigin = origin;
let failSave = false;
let delayProbe: (() => Promise<Response>) | undefined;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: pairingAdmin(observed, grants, key, "Test PC", {
    localOrigin,
    now: () => time,
    probe: async (url, init) => {
      const req = new Request(url, init);
      assert.equal(req.url, savedOrigin + "/v1/health");
      assert.equal(req.method, "HEAD");
      assert.equal(req.headers.has("authorization"), false);
      assert.equal(req.redirect, "manual");
      probeCount++;
      if (delayProbe) return delayProbe();
      if (upstreamStatus === 530)
        return new Response(null, { status: 530, headers: { server: "cloudflare" } });
      if (upstreamStatus === 0) throw Error("offline");
      if (wrongInstance)
        return new Response(null, { status: 204, headers: { "X-CodexBun-Instance": "other" } });
      return upstreamStatus === 204 ? phone(req) : new Response(null, { status: upstreamStatus });
    },
    upgrade: async (url, instance, signal) => {
      assert.equal(url, savedOrigin);
      assert.equal(instance, session.instanceId);
      upgradeCount++;
      return delayUpgrade ? delayUpgrade(signal) : true;
    },
    persistOrigin: (value) => {
      grants.selectOrigin(value, () => {
        if (failSave) throw Error("disk full");
        savedOrigin = value;
      });
    },
  }),
});
const control = createMobilePairingControl({
  MOBILE_PAIR_ADMIN_PORT: String(server.port),
  CODEXBUN_MOBILE_BRIDGE_KEY: key,
});
const phone = pairingApi(
  session,
  () => {},
  Date.now,
  undefined,
  (token) => grants.permissions(digest(token)),
);
const hostStatus = (api: typeof phone, token: string) =>
  api(new Request(origin + "/v1/host", { headers: { authorization: "Bearer " + token } }));
const request = (path: string, token: string, body?: object) =>
  new Request(origin + path, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
function restart() {
  const reopened = Database.deserialize(db.serialize());
  try {
    const store = catalogGrant(reopened);
    return { hash: store.get(), active: store.active(), persistent: store.persistent() };
  } finally {
    reopened.close();
  }
}
try {
  assert.equal((await phone(request("/v1/admin/invite", key))).status, 404);
  assert.equal((await fetch(new URL("/v1/admin/state", server.url))).status, 403);
  assert.equal(
    (
      await fetch(new URL("/v1/admin/state", server.url), {
        headers: { authorization: `Bearer ${key}`, origin },
      })
    ).status,
    403,
  );
  assert.equal((await control.state()).persistent, true);
  assert.equal((await control.state()).localOrigin, localOrigin);
  assert.equal(
    ((await (await phone(new Request(origin + "/v1/host"))).json()) as { localOrigin?: string })
      .localOrigin,
    undefined,
  );
  assert.equal(probeCount, 0);
  for (const [code, status] of [
    [429, "limited"],
    [200, "unexpected"],
    [0, "unreachable"],
    [502, "unreachable"],
    [530, "cloudflare530"],
    [204, "reachable"],
  ] as const) {
    upstreamStatus = code;
    time += 5000;
    const state = await control.state(true);
    assert.equal(state.tunnel?.status, status);
    assert.equal(state.available, true);
    assert.deepEqual((await control.state()).tunnel, state.tunnel);
  }
  assert.equal(probeCount, 6);
  assert.equal(upgradeCount, 1);
  assert.equal((await control.state(true)).tunnel?.status, "reachable");
  assert.equal(probeCount, 6); // Refresh bursts are coalesced.
  time += 5000;
  wrongInstance = true;
  assert.equal((await control.state(true)).tunnel?.status, "unexpected");
  wrongInstance = false;
  await control.setPersistent(false);
  const invite = await control.invite();
  const { kind, invite: nonce } = offer!;
  assert.equal(invite.svg, inviteSvg(JSON.stringify({ kind, origin, invite: nonce })));
  const claim = await phone(request("/v1/claim", "", { invite: nonce }));
  assert.equal(claim.status, 201);
  assert.equal((await control.state()).awaitingApproval, true);
  await assert.rejects(control.invite(), /409/);
  const { ticket, short } = (await claim.json()) as { ticket: string; short: string };
  assert.equal((await control.approve(short, true)).approved, true);
  assert.equal((await control.state()).awaitingApproval, false);
  assert.equal((await control.state()).awaitingPickup, true);
  await assert.rejects(control.invite(), /409/);
  const { token } = (await (await phone(request("/v1/poll", ticket))).json()) as { token: string };
  assert.deepEqual(session.host(token), { host: "Test PC" });
  assert.equal((await control.state()).bound, true);
  assert.deepEqual(restart(), { hash: undefined, active: undefined, persistent: false });
  assert.equal(grants.allowsFull(grants.get()!), true);
  const bindingId = grants.get()!;
  assert.equal((await control.state()).permissions?.approveRequests, false);
  await control.setPermission({ bindingId, permission: "approveRequests", enabled: true });
  assert.equal((await control.state()).permissions?.approveRequests, true);
  assert.equal((await control.state()).permissions?.createThread, false);
  await assert.rejects(
    control.setPermission({ bindingId: "stale", permission: "createProject", enabled: true }),
  );
  await control.setPermission({ bindingId, permission: "createProject", enabled: true });
  await control.setPermission({ bindingId, permission: "otherModes", enabled: true });
  const paused = await control.setPermission({
    bindingId,
    permission: "readProjects",
    enabled: false,
  });
  assert.equal(paused.bound, true);
  assert.equal(paused.enabled, false);
  assert.equal(paused.permissions?.createProject, true);
  const pausedStatus = (await (await hostStatus(phone, token)).json()) as { permissions: unknown };
  assert.deepEqual(pausedStatus.permissions, paused.permissions);
  await control.setPersistent(true);
  assert.deepEqual(restart(), { hash: grants.get(), active: undefined, persistent: true });
  const reopened = Database.deserialize(db.serialize());
  assert.deepEqual(catalogGrant(reopened).permissions(bindingId), paused.permissions);
  const restartedGrants = catalogGrant(reopened);
  restartedGrants.selectOrigin(origin);
  const other = Database.deserialize(db.serialize());
  const moved = catalogGrant(other);
  moved.selectOrigin("https://moved.example.test");
  assert.equal(moved.get(), undefined);
  moved.selectOrigin(origin);
  assert.equal(moved.get(), undefined);
  other.close();
  const restarted = pairing("Test PC", origin, restartedGrants);
  const restartedApi = pairingApi(
    restarted,
    () => {},
    Date.now,
    undefined,
    (bearer) => restartedGrants.permissions(digest(bearer)),
  );
  assert.equal((await hostStatus(restartedApi, token)).status, 200);
  const replacement = restarted.claim(restarted.invite().invite)!;
  assert.equal(restarted.approve(replacement.short), true);
  const pickup = restarted.poll(replacement.ticket);
  if (pickup?.status !== "bound") throw Error("Re-pairing failed");
  assert.equal((await hostStatus(restartedApi, token)).status, 403);
  const replacementStatus = await hostStatus(restartedApi, pickup.token);
  assert.equal(replacementStatus.status, 200);
  const replacementBody = (await replacementStatus.json()) as { permissions: unknown };
  assert.deepEqual(replacementBody.permissions, {
    readProjects: true,
    allowFull: false,
    otherModes: false,
    approveRequests: false,
    createProject: false,
    createThread: false,
  });
  reopened.close();
  await control.setPermission({ bindingId, permission: "readProjects", enabled: true });
  assert.equal(restart().active, grants.get());
  await control.setPersistent(false);
  assert.equal(restart().hash, undefined);
  assert.deepEqual(session.host(token), { host: "Test PC" });
  assert.equal(grants.allowsFull(grants.get()!), true);
  const oldHash = grants.get()!;
  const oldOffer = session.invite();
  let closed = false;
  session.watchHost(token)!.attach(() => {
    closed = true;
  });
  assert.equal((await control.setOrigin(origin)).bound, true);
  failSave = true;
  await assert.rejects(control.setOrigin("https://new.example.test"));
  failSave = false;
  assert.equal(closed, false);
  assert.equal(grants.get(), oldHash);
  const started = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<Response>();
  delayProbe = () => {
    started.resolve();
    return delayed.promise;
  };
  time += 5000;
  const beforeStale = upgradeCount;
  const stale = control.state(true);
  await started.promise;
  delayProbe = undefined;
  const updated = await control.setOrigin("https://new.example.test");
  assert.equal(updated.tunnel, undefined);
  assert.equal(updated.bound, false);
  assert.equal(closed, true);
  assert.equal(session.host(token), undefined);
  assert.equal(grants.allowsFull(oldHash), false);
  delayed.resolve(await phone(new Request(origin + "/v1/health", { method: "HEAD" })));
  assert.equal((await stale).tunnel, undefined);
  assert.equal(upgradeCount, beforeStale); // A canceled HEAD never triggers WSS.
  assert.equal(session.claim(oldOffer.invite), undefined);
  assert.equal((await control.state(true)).tunnel?.status, "reachable");
  const nextInvite = await control.invite();
  assert.equal(offer!.origin, savedOrigin);
  assert.equal(
    nextInvite.svg,
    inviteSvg(JSON.stringify({ kind, origin: savedOrigin, invite: offer!.invite })),
  );
  const pending = session.claim(offer!.invite)!;
  await control.setOrigin(origin);
  assert.equal(session.approve(pending.short), false);
  assert.equal(session.poll(pending.ticket), undefined);
  const upgraded = Promise.withResolvers<void>();
  let aborted = false;
  delayUpgrade = (signal) => {
    upgraded.resolve();
    return new Promise((resolve) =>
      signal.addEventListener(
        "abort",
        () => {
          aborted = true;
          resolve(true); // Late success cannot publish after revoke.
        },
        { once: true },
      ),
    );
  };
  const running = control.state(true);
  await upgraded.promise;
  await control.revoke();
  assert.equal(aborted, true);
  assert.equal((await running).tunnel, undefined);
  assert.equal((await control.state()).tunnel, undefined);
  assert.equal((await control.state()).localOrigin, localOrigin);
  assert.equal(grants.allowsFull(oldHash), false);
  assert.equal(session.host(token), undefined);

  await control.invite();
  for (const approve of [false, true]) {
    const expired = offer!.invite;
    const expiring = session.claim(expired);
    assert.ok(expiring);
    if (approve) assert.equal((await control.approve(expiring.short, false)).approved, true);
    await assert.rejects(control.invite(), /409/);
    time += 120000;
    assert.equal((await control.state()).awaitingApproval, false);
    assert.equal((await control.state()).awaitingPickup, false);
    assert.equal(session.poll(expiring.ticket), undefined);
    await control.invite();
    assert.notEqual(offer!.invite, expired);
  }
} finally {
  await server.stop(true);
  db.close();
}
