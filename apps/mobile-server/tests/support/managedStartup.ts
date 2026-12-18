import { Database } from "bun:sqlite";
import { catalogGrant } from "../../src/pairing/catalogGrant.ts";
import { managedPairingModes } from "../../../desktop/src/host/app/mobile/managedPairingModes.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startManagedMobileService } from "../../../desktop/src/host/app/mobile/managedService.ts";
import { createMobilePairingControl } from "../../../desktop/src/host/app/mobile/pairingControl.ts";

const profile = mkdtempSync(join(tmpdir(), "codexbun-managed-mobile-"));
const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
const env = {
  ...process.env,
  LOCALAPPDATA: profile,
  CODEXBUN_MOBILE_BRIDGE_KEY: "a".repeat(64),
  MOBILE_DEVICE_ALIAS: "Test PC",
  MOBILE_PUBLIC_ORIGIN: "https://example.test",
  MOBILE_PAIR_PORT: "0",
  MOBILE_PAIR_ADMIN_PORT: String(reservation.port),
};
await reservation.stop(true);
async function until(check: () => Promise<boolean>) {
  const limit = Date.now() + 4000;
  while (!(await check())) {
    assert.ok(Date.now() < limit, "timed out waiting for managed service state");
    await Bun.sleep(30);
  }
}
const entry = fileURLToPath(new URL("../../src/pairing/main.ts", import.meta.url));
try {
  const control = createMobilePairingControl(env);
  const bundle = await Bun.build({ entrypoints: [entry], outdir: profile, target: "bun" });
  assert.ok(bundle.success);
  const bundledEntry = bundle.outputs[0].path;
  // Bun stands in for cloudflared so the test never publishes a public endpoint.
  await Bun.write(
    join(profile, "tunnel"),
    `
    if (process.env.CODEXBUN_MOBILE_BRIDGE_KEY) process.exit(1);
    const url = new URL(process.argv.at(-1));
    if (url.hostname !== "127.0.0.1" || !Number(url.port)) process.exit(1);
    if ((await fetch(url)).status !== 503) process.exit(1);
    console.log("| https://fixture.trycloudflare.com |");
    console.error("Registered tunnel connection connIndex=0");
    setTimeout(() => {
      console.error("Retrying connection in up to 2s connIndex=0");
      setTimeout(() => console.error("Registered tunnel connection connIndex=0"), 2000);
    }, 800);
    setInterval(() => {}, 60000);
  `,
  );
  for (const expectPersistent of [true, false]) {
    const serviceEnv = expectPersistent
      ? env
      : {
          ...env,
          MOBILE_PUBLIC_ORIGIN: undefined,
          MOBILE_QUICK_TUNNEL: "1",
          CLOUDFLARED_PATH: process.execPath,
        };
    const owner = startManagedMobileService(serviceEnv, bundledEntry);
    try {
      await until(async () => !owner.status() && (await control.state()).available);
      assert.equal((await control.state()).persistent, expectPersistent);
      assert.equal(
        (await control.state()).origin,
        expectPersistent ? env.MOBILE_PUBLIC_ORIGIN : "https://fixture.trycloudflare.com",
      );
      assert.ok((await control.invite()).svg.startsWith("<svg"));
      if (!expectPersistent) {
        await until(async () => {
          const state = await control.state();
          return state.available && !state.origin;
        });
        await assert.rejects(() => control.invite());
        await until(
          async () => (await control.state()).origin === "https://fixture.trycloudflare.com",
        );
        assert.ok((await control.invite()).svg.startsWith("<svg"));
      }
      await control.setPersistent(false);
    } finally {
      assert.equal(await owner.close(), "confirmed");
      await until(async () => !(await control.state()).available);
    }
  }
  // Some cloudflared builds print the final provisioning error to stdout, then exit immediately.
  await Bun.write(
    join(profile, "tunnel"),
    'console.log("quick tunnel provisioning failed with status 429: [10000] Tunnelstore request failed"); process.exitCode = 1;',
  );
  const limited = startManagedMobileService(
    {
      ...env,
      MOBILE_PUBLIC_ORIGIN: undefined,
      MOBILE_QUICK_TUNNEL: "1",
      CLOUDFLARED_PATH: process.execPath,
    },
    bundledEntry,
  );
  try {
    await until(async () => Boolean(limited.status()?.includes("HTTP 429")));
    assert.match(limited.status()!, /2 分钟/);
    assert.equal((await control.state()).available, false);
  } finally {
    assert.equal(await limited.close(), "confirmed");
  }
  const manualEnv = { ...env, MOBILE_PUBLIC_ORIGIN: undefined, MOBILE_QUICK_TUNNEL: undefined };
  const fixed = "https://phone.example.test";
  for (const firstStart of [true, false]) {
    const owner = startManagedMobileService(manualEnv, bundledEntry);
    try {
      await until(async () => !owner.status() && (await control.state()).available);
      const state = await control.state();
      assert.equal(state.canConfigureOrigin, true);
      assert.equal(state.bound, false);
      if (firstStart) {
        assert.equal(state.origin, undefined);
        await assert.rejects(() => control.invite());
        await assert.rejects(() => control.setOrigin("http://phone.example.test"));
        assert.equal((await control.setOrigin(fixed)).origin, fixed);
      } else assert.equal(state.origin, fixed);
      assert.ok((await control.invite()).svg.startsWith("<svg"));
    } finally {
      assert.equal(await owner.close(), "confirmed");
      await until(async () => !(await control.state()).available);
    }
  }
  const db = new Database(join(profile, "CodexBun", "mobile", "binding.sqlite"));
  const grant = catalogGrant(db);
  grant.setPersistent(true);
  grant.set("b".repeat(64));
  db.close();
  const modes = managedPairingModes(
    { ...manualEnv, CLOUDFLARED_PATH: process.execPath },
    bundledEntry,
  );
  const desktop = createMobilePairingControl(manualEnv, modes.status, modes);
  modes.start();
  try {
    await until(async () => (await desktop.state()).bound);
    await desktop.changeQuickTunnel("start");
    await until(async () => Boolean((await desktop.state()).quickTunnel?.retryAt));
    await assert.rejects(desktop.changeQuickTunnel("renew"));
    await desktop.changeQuickTunnel("stop");
    await until(async () => (await desktop.state()).bound);
    await assert.rejects(desktop.changeQuickTunnel("start"));
  } finally {
    await modes.close();
  }
  await Bun.write(
    join(profile, "tunnel"),
    `console.log("| https://fixture.trycloudflare.com |"); console.error("Registered tunnel connection connIndex=0");setInterval(()=>{},60000)`,
  );
  const owner = managedPairingModes(
    { ...manualEnv, CLOUDFLARED_PATH: process.execPath },
    bundledEntry,
  );
  const api = createMobilePairingControl(manualEnv, owner.status, owner);
  owner.start();
  try {
    await until(async () => (await api.state()).bound);
    for (const action of ["start", "renew"] as const) {
      const before = await api.state();
      await api.changeQuickTunnel(action);
      await until(async () => (await api.state()).available);
      const temp = await api.state();
      assert.notEqual(temp.instanceId, before.instanceId);
      assert.equal(temp.origin, "https://fixture.trycloudflare.com");
      assert.equal(temp.bound, false);
      assert.equal((await api.setPersistent(true)).persistent, false);
      assert.equal(temp.canConfigureOrigin, false);
    }
    await api.changeQuickTunnel("stop");
    await until(async () => (await api.state()).available);
    const restored = await api.state();
    assert.equal(restored.origin, fixed);
    assert.equal(restored.bindingId, "b".repeat(64));
  } finally {
    await owner.close();
  }
} finally {
  rmSync(profile, { recursive: true, force: true });
}
