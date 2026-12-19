import assert from "node:assert/strict";
import { mock } from "bun:test";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readdirSync, rmdirSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import {
  isLanPin,
  lanPairingKind,
  presenceSocketPath,
  readInvitation,
  type MobilePairingState,
} from "@codexbun/mobile-protocol/pairing";
import { inviteSvg } from "../../src/pairing/qr.ts";

const address = "192.168.42.17";
const key = "d".repeat(64);
const profile = mkdtempSync(join(tmpdir(), "codexbun-lan-"));
let qr: string | undefined;
const encode = inviteSvg;
await mock.module("../../src/pairing/qr.ts", () => ({
  inviteSvg(value: string) {
    qr = value;
    return encode(value);
  },
}));
await mock.module("node:os", () => ({
  tmpdir: () => profile,
  homedir: () => profile,
  networkInterfaces: () => ({
    test: [{ family: "IPv4", address, internal: false }],
  }),
}));
const { lanAddress } = await import("../../src/connectivity/lanEndpoint.ts");
assert.equal(lanAddress(undefined, true), undefined);
assert.equal(lanAddress(address, true), address);
assert.throws(() => lanAddress(address, false));
for (const invalid of ["", "0.0.0.0", "127.0.0.1", "192.168.42.18", "::1", "8.8.8.8"])
  assert.throws(() => lanAddress(invalid, true));

Object.assign(process.env, {
  LOCALAPPDATA: profile,
  MOBILE_LAN_ADDRESS: address,
  MOBILE_PUBLIC_ORIGIN: "https://fixed.example.test",
  MOBILE_QUICK_TUNNEL: "session",
  MOBILE_PAIR_PORT: "12345",
  MOBILE_PAIR_ADMIN_PORT: "0",
  CODEXBUN_MOBILE_BRIDGE_KEY: key,
  CODEXBUN_PUSH_PROVIDER: "expo",
  CODEXBUN_PUSH_ENDPOINT: "invalid",
});
const realServe = Bun.serve;
const realFetch = fetch;
const realSetTimeout = setTimeout;
const servers: ReturnType<typeof Bun.serve>[] = [];
let phonePort: number | undefined;
let adminPort: number | undefined;
let certificate: string | undefined;
let expire: (() => void) | undefined;
// Rebind only here, at the test boundary; production requests the synthetic LAN IP.
Bun.serve = ((options: Parameters<typeof realServe>[0]) => {
  const tls = "tls" in options ? options.tls : undefined;
  const phone = Boolean(tls);
  assert("hostname" in options);
  assert.equal(options.hostname, phone ? address : "127.0.0.1");
  assert.equal(options.port, 0);
  const server = realServe({ ...options, hostname: "127.0.0.1" });
  servers.push(server);
  if (phone) {
    assert(tls && !Array.isArray(tls) && typeof tls.cert === "string");
    certificate = tls.cert;
    phonePort = server.port;
  } else adminPort = server.port;
  return server;
}) as typeof Bun.serve;
globalThis.fetch = Object.assign(
  () => {
    assert.fail("LAN service attempted outbound fetch");
  },
  { preconnect: realFetch.preconnect },
);
globalThis.setTimeout = ((callback: () => void, delay: number) => {
  if (delay >= 12 * 60 * 60 * 1000 - 5000) {
    assert(delay <= 12 * 60 * 60 * 1000);
    expire = callback;
    return realSetTimeout(() => {}, delay);
  }
  return realSetTimeout(callback, delay);
}) as typeof setTimeout;

let verified = false;
try {
  await import("../../src/pairing/main.ts");
  assert.equal(servers.length, 2);
  assert(phonePort && adminPort && phonePort !== adminPort && certificate && expire);
  const leaf = new X509Certificate(certificate);
  assert.equal(leaf.checkIP(address), address);
  assert.equal(leaf.checkIP("127.0.0.1"), undefined);
  assert.equal(leaf.ca, false);
  assert(leaf.verify(leaf.publicKey));
  assert(Date.parse(leaf.validTo) - Date.now() <= 12 * 60 * 60 * 1000);
  const pin = createHash("sha256").update(leaf.raw).digest("hex");
  const origin = `https://${address}:${phonePort}`;
  function checkPeer(_name: string, peer: PeerCertificate) {
    if (createHash("sha256").update(peer.raw).digest("hex") !== pin)
      return new Error("Unexpected leaf");
    return checkServerIdentity(address, peer);
  }
  const admin = (path: string, body?: object, authorized = true) =>
    realFetch(`http://127.0.0.1:${adminPort}/v1/admin/${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        ...(authorized && { authorization: `Bearer ${key}` }),
        "content-type": "application/json",
        "x-codexbun-check-tunnel": "1",
      },
      body: body && JSON.stringify(body),
    });
  function phone(path: string, body?: object, token?: string, trust = true): Promise<Response> {
    return new Promise((resolve, reject) => {
      const payload = body && JSON.stringify(body);
      const req = request(
        {
          hostname: "127.0.0.1",
          port: phonePort,
          path: `/v1/${path}`,
          method: body ? "POST" : "GET",
          ...(trust && {
            ca: certificate,
            checkServerIdentity: checkPeer,
          }),
          headers: {
            ...(token && { authorization: `Bearer ${token}` }),
            ...(payload && {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            }),
          },
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => (text += chunk));
          response.on("end", () => resolve(new Response(text, { status: response.statusCode })));
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
  }
  const state = (await (await admin("state")).json()) as MobilePairingState;
  assert.equal(state.lan, true);
  assert.equal(state.available, true);
  assert.equal(state.origin, origin);
  assert.equal(state.localOrigin, undefined);
  assert.equal(state.tunnel, undefined);
  assert.equal(state.persistent, false);
  assert.equal(state.canConfigureOrigin, false);
  assert.equal(state.bound, false);
  assert.equal((await admin("state", undefined, false)).status, 403);
  assert.equal((await admin("settings", { persistent: true })).status, 409);
  assert.equal((await admin("origin", { origin: "https://other.example.test" })).status, 409);
  await assert.rejects(phone("host", undefined, undefined, false));
  assert.equal((await phone("admin/state", undefined, key)).status, 404);
  const offer = await admin("invite", {});
  assert.equal(offer.status, 201);
  assert(qr);
  assert.equal((JSON.parse(qr) as { kind: string }).kind, lanPairingKind);
  const parsed = readInvitation(qr);
  assert(parsed && isLanPin(parsed.lanPin));
  assert.equal(parsed.origin, origin);
  assert.equal(parsed.lanPin, pin);
  const invite = parsed.invite;
  const claim = await phone("claim", { invite });
  assert.equal(claim.status, 201);
  const { ticket, short } = (await claim.json()) as { ticket: string; short: string };
  assert.deepEqual(await (await phone("poll", {}, ticket)).json(), { status: "pending" });
  assert.equal((await admin("invite", {})).status, 409);
  assert.deepEqual(await (await admin("approve", { code: short })).json(), { approved: true });
  const pickedUp = await phone("poll", {}, ticket);
  assert.equal(pickedUp.status, 200);
  const { token } = (await pickedUp.json()) as { token: string };
  assert.equal((await phone("host", undefined, token)).status, 200);
  let checkedLivePeer = false;
  const live = new WebSocket(`wss://127.0.0.1:${phonePort}${presenceSocketPath}`, {
    headers: { authorization: `Bearer ${token}` },
    tls: {
      ca: certificate,
      checkServerIdentity(hostname, peer) {
        checkedLivePeer = true;
        return checkPeer(hostname, peer);
      },
    },
  });
  const closed = new Promise<CloseEvent>((resolve) => live.addEventListener("close", resolve));
  const presence = await new Promise<string>((resolve, reject) => {
    live.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
    live.addEventListener("error", () => reject(new Error("Pinned WSS failed")), { once: true });
  });
  assert.equal(checkedLivePeer, true);
  assert.deepEqual(JSON.parse(presence), { host: state.host });
  assert.deepEqual(await (await admin("revoke", {})).json(), { revoked: true });
  assert.equal((await closed).code, 1008);
  assert.equal((await phone("host", undefined, token)).status, 403);
  assert.deepEqual(readdirSync(profile), []);
  verified = true;
} finally {
  Bun.serve = realServe;
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
  if (!verified) await Promise.all(servers.map((server) => server.stop(true)));
  rmdirSync(profile);
}
assert(expire);
console.info("LAN_PAIRING_AND_EXPIRY_VERIFIED");
expire();
