import assert from "node:assert/strict";
import { cloudflaredEndpoint } from "../../src/connectivity/cloudflared.ts";
import { externalHttpsEndpoint } from "../../src/connectivity/publicOrigin.ts";

process.env.CLOUDFLARED_PATH = process.execPath;
process.env.CODEXBUN_MOBILE_BRIDGE_KEY = "must-not-be-forwarded";
const baseline = process.listenerCount("exit");
const signal = new AbortController().signal;
const origin = "https://fixture.trycloudflare.com";
const local = "http://127.0.0.1:7000";
const provider = cloudflaredEndpoint({ allocationMs: 1000, registrationMs: 100 });

const external = externalHttpsEndpoint("https://phone.example.test").open(local, signal);
const reader = external.states()[Symbol.asyncIterator]();
assert.equal(external.ownership, "external");
assert.deepEqual((await reader.next()).value, {
  lifecycle: "open",
  publicOrigin: "https://phone.example.test",
  registration: "not-applicable",
  probe: "unconfirmed",
});
const waiting = reader.next();
await external.release();
await external.release();
assert.equal((await waiting).value?.lifecycle, "closed");
assert.equal((await reader.next()).done, true);
assert.equal(process.listenerCount("exit"), baseline);
assert.throws(() => provider.open(local, AbortSignal.abort()), { name: "AbortError" });

for (const [path, failure, publicOrigin] of [
  ["/no-allocation", "allocation-timeout", null],
  ["/no-registration", "registration-timeout", origin],
  ["/limited", "rate-limited", null],
] as const) {
  const lease = provider.open(local + path, signal);
  try {
    const states = [];
    for await (const state of lease.states()) states.push(state);
    assert.equal(states[0]?.publicOrigin, null);
    assert.equal(states.at(-1)?.publicOrigin, publicOrigin);
    assert.equal(states.at(-1)?.lifecycle, "failed");
    assert.equal(states.at(-1)?.failure, failure);
    if (publicOrigin) assert.equal(states[1]?.registration, "pending");
  } finally {
    await lease.release();
  }
  assert.equal(process.listenerCount("exit"), baseline);
}

const lease = provider.open(local + "/reconnect", signal);
const registrations = [];
try {
  for await (const state of lease.states()) {
    registrations.push(state.registration);
    if (registrations.length === 5) {
      assert.equal(state.publicOrigin, origin);
      break;
    }
  }
} finally {
  const first = lease.release();
  assert.equal(lease.release(), first);
  await first;
}
assert.deepEqual(registrations, ["pending", "pending", "registered", "lost", "registered"]);
assert.equal(process.listenerCount("exit"), baseline);
for await (const state of lease.states()) assert.equal(state.lifecycle, "closed");
