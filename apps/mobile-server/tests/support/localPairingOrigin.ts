import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { MobilePairingState } from "@codexbun/mobile-protocol/pairing";

const profile = await mkdtemp(join(tmpdir(), "codexbun-source-admin-"));
const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const adminOrigin = reservation.url.origin;
const adminPort = String(reservation.port);
await reservation.stop(true);
const key = "a".repeat(64);
const entry = fileURLToPath(new URL("../../src/pairing/main.ts", import.meta.url));
const child = Bun.spawn([process.execPath, "--no-env-file", entry, "--desktop-managed"], {
  stdin: "pipe",
  stdout: "ignore",
  stderr: "inherit",
  env: {
    ...process.env,
    LOCALAPPDATA: profile,
    CODEXBUN_MOBILE_BRIDGE_KEY: key,
    CODEXBUN_PUSH_PROVIDER: undefined,
    MOBILE_DEVICE_ALIAS: "Synthetic phone listener",
    MOBILE_QUICK_TUNNEL: undefined,
    MOBILE_PUBLIC_ORIGIN: "https://example.test",
    MOBILE_PAIR_PORT: "0",
    MOBILE_PAIR_ADMIN_PORT: adminPort,
  },
});
function request(url: string, init?: RequestInit) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(300) });
}
try {
  const url = adminOrigin + "/v1/admin/state";
  const deadline = performance.now() + 4000;
  let state: MobilePairingState | undefined;
  while (!state) {
    assert.equal(child.exitCode, null, "pairing process exited before admin was ready");
    assert(performance.now() < deadline, "source admin did not respond within 4 seconds of spawn");
    const response = await request(url, {
      headers: { authorization: `Bearer ${key}` },
    }).catch(() => undefined);
    if (response?.ok) state = (await response.json()) as MobilePairingState;
    else await Bun.sleep(30);
  }
  assert.match(state.localOrigin ?? "", /^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
  assert.notEqual(state.localOrigin, adminOrigin);
  const health = await request(state.localOrigin + "/v1/health", { method: "HEAD" });
  assert.equal(health.status, 204);
  assert.equal(health.headers.get("x-codexbun-instance"), state.instanceId);
  assert.equal(
    (
      await request(state.localOrigin + "/v1/admin/state", {
        headers: { authorization: `Bearer ${key}` },
      })
    ).status,
    404,
  );
  const unauthorized = await request(url);
  assert.equal(unauthorized.status, 403);
  assert.deepEqual(await unauthorized.json(), {});
} finally {
  void child.stdin.end();
  const timer = setTimeout(() => child.kill(), 500);
  await child.exited;
  clearTimeout(timer);
  await rm(profile, { recursive: true, force: true });
}
