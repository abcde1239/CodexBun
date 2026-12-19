import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { notificationPushPath, type ResponseFeed } from "@codexbun/mobile-protocol/notifications";
import { operationCommits } from "../../src/desktop/operationCommits.ts";
import { pairingAccess } from "../../src/pairing/access.ts";
import { catalogGrant } from "../../src/pairing/catalogGrant.ts";
import { notificationPush } from "../../src/push.ts";

const original = "original-device";
const replacement = "replacement-device";
const token = `ExpoPushToken[${"a".repeat(22)}]`;
const instance = "1a000000-1000-4000-8000-000000000000";

async function fixture() {
  const { Database } = await import("bun:sqlite");
  const db = new Database(":memory:");
  const grants = catalogGrant(db);
  const commits = operationCommits(() => 0);
  let clearedChats = 0;
  let feed: ResponseFeed = { instance, latest: 2, events: [] };
  const delivery = Promise.withResolvers<AbortSignal>();
  const push = notificationPush(
    db,
    grants.get,
    grants.active,
    async () => feed,
    async (_token, signal) => {
      delivery.resolve(signal);
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve("provider-error"), { once: true });
      });
    },
    () => 0,
    grants.persistent,
  );
  const access = pairingAccess(grants, commits, { clear: () => clearedChats++ }, push, false);
  const pushRequest = (binding: string, register = false) =>
    push.http(
      new Request(`https://example.test${notificationPushPath}`, {
        method: register ? "POST" : "GET",
        headers: { "Content-Type": "application/json" },
        body: register ? JSON.stringify({ token }) : undefined,
      }),
      binding,
    );
  const pushStatus = async (binding = original, register = false) => {
    const reply = await pushRequest(binding, register);
    assert.equal(reply.status, 200);
    return ((await reply.json()) as { status: string }).status;
  };
  return {
    access,
    commits,
    pushRequest,
    pushStatus,
    async bindOriginal(allowFull = false) {
      access.sessionGrants.set(original, allowFull);
      assert.equal(await pushStatus(original, true), "registered");
    },
    clearedChats: () => clearedChats,
    reserve: () =>
      commits.forward(
        () => true,
        async (ticket) => ticket,
      ),
    startDelivery() {
      feed = { instance, latest: 3, events: [{ sequence: 3, status: "completed" }] };
      return { signal: delivery.promise, done: push.tick() };
    },
    close: () => db.close(),
  };
}

const transitions: Record<string, (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>> = {
  "grant replacement clears old tickets, chats, and push registration": async (f) => {
    await f.bindOriginal(true);
    const ticket = await f.reserve();
    const clears = f.clearedChats();

    f.access.sessionGrants.set(replacement);
    assert.equal(f.access.adminGrants.permissions(original), undefined);
    assert.equal(f.access.adminGrants.permissions(replacement)?.allowFull, false);
    assert.equal(f.commits.consume(ticket), false);
    assert.equal(f.clearedChats(), clears + 1);
    assert.equal((await f.pushRequest(original)).status, 403);
    assert.equal(await f.pushStatus(replacement), "unregistered");

    // Reapplying the same binding ID isolates explicit cleanup from lookup-time ID checks.
    assert.equal(await f.pushStatus(replacement, true), "registered");
    f.access.sessionGrants.set(replacement);
    assert.equal(await f.pushStatus(replacement), "unregistered");
  },
  "rejected permission changes keep tickets; accepted changes invalidate them without dropping push":
    async (f) => {
      await f.bindOriginal();
      const change = { bindingId: original, permission: "createThread" as const, enabled: true };
      const rejectedTicket = await f.reserve();
      const clears = f.clearedChats();
      assert.equal(
        f.access.adminGrants.updatePermission({ ...change, bindingId: replacement }),
        false,
      );
      assert.equal(f.commits.consume(rejectedTicket), true);
      assert.equal(f.access.adminGrants.permissions(original)?.createThread, false);

      const acceptedTicket = await f.reserve();
      assert.equal(f.access.adminGrants.updatePermission(change), true);
      assert.equal(f.access.adminGrants.permissions(original)?.createThread, true);
      assert.equal(f.commits.consume(acceptedTicket), false);
      assert.equal(f.clearedChats(), clears);
      assert.equal(await f.pushStatus(), "registered");
    },
  "origin loss aborts a pending wake but retains registration until origin replacement": async (
    f,
  ) => {
    await f.bindOriginal();
    const ticket = await f.reserve();
    const clears = f.clearedChats();
    const delivery = f.startDelivery();
    const signal = await Promise.race([
      delivery.signal,
      delivery.done.then(() => assert.fail("Push delivery did not start")),
    ]);
    assert.equal(signal.aborted, false);

    f.access.originUnavailable();
    assert.equal(signal.aborted, true);
    await delivery.done;
    assert.equal(f.commits.consume(ticket), false);
    assert.equal(f.clearedChats(), clears + 1);
    assert.equal(await f.pushStatus(), "registered");

    const nextTicket = await f.reserve();
    f.access.originChanged();
    assert.equal(f.commits.consume(nextTicket), false);
    assert.equal(f.clearedChats(), clears + 2);
    assert.equal(await f.pushStatus(), "unregistered");
  },
  "pause invalidates work and blocks access without dropping registration on resume": async (f) => {
    assert.equal(f.access.resumeSharing(), false);
    await f.bindOriginal();
    const ticket = await f.reserve();
    const clears = f.clearedChats();

    f.access.pauseSharing();
    assert.equal(f.access.adminGrants.get(), original);
    assert.equal(f.access.adminGrants.active(), undefined);
    assert.equal(f.access.adminGrants.permissions(original)?.readProjects, false);
    assert.equal(f.commits.consume(ticket), false);
    assert.equal(f.clearedChats(), clears + 1);
    assert.equal((await f.pushRequest(original)).status, 403);

    assert.equal(f.access.resumeSharing(), true);
    assert.equal(f.access.adminGrants.active(), original);
    assert.equal(await f.pushStatus(), "registered");
  },
};

// Use one Bun process for SQLite, with a fresh database and a separate result for every case.
if (import.meta.main) {
  const results: Record<string, string | null> = {};
  for (const [name, verify] of Object.entries(transitions)) {
    try {
      const f = await fixture();
      try {
        await verify(f);
      } finally {
        f.close();
      }
      results[name] = null;
    } catch (error) {
      results[name] = error instanceof Error ? (error.stack ?? error.message) : String(error);
    }
  }
  console.log(JSON.stringify(results));
} else {
  const { beforeAll, it } = await import("vite-plus/test");
  let results: Record<string, string | null>;
  beforeAll(() => {
    const output = execFileSync("bun", ["--no-env-file", fileURLToPath(import.meta.url)], {
      encoding: "utf8",
      timeout: 8000,
    });
    results = JSON.parse(output);
  }, 10_000);
  for (const name of Object.keys(transitions)) {
    it(name, () => assert.equal(results[name], null, results[name] ?? `Missing result: ${name}`));
  }
}
