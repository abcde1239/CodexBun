import assert from "node:assert/strict";
import { terminalConflict } from "../../../src/host/orchestration/execution/mobileReplay.ts";
import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Progress } from "@codexbun/mobile-protocol/chats";
import { operationCommits } from "../../../../mobile-server/src/desktop/operationCommits.ts";
import { localBridge } from "../../../../mobile-server/src/desktop/loopback.ts";
import { sharedChats } from "../../../../mobile-server/src/chats/shares.ts";
import { serveChats } from "../../../../mobile-server/src/phone/socket.ts";
import { pairingApi } from "../../../../mobile-server/src/phone/http.ts";
import { digest, pairing } from "../../../../mobile-server/src/pairing/session.ts";
import { listenChatBridge } from "../../../src/host/app/mobile/listenChatBridge.ts";

const threadId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const otherThread = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const threads = [
  { id: threadId, title: "Main" },
  { id: otherThread, title: "Other" },
];
const bearer = "a".repeat(43);
const key = "c".repeat(64);
const origin = "https://example.test";
const workspacePath = await realpath(await mkdtemp(join(tmpdir(), "codexbun-mobile-recovery-")));
const receiptPath = join(workspacePath, "operations.sqlite");
const legacy = new Database(receiptPath);
legacy.exec(`CREATE TABLE operations
  (op TEXT PRIMARY KEY, route TEXT NOT NULL, signature TEXT NOT NULL, status TEXT NOT NULL, result TEXT);
  CREATE TABLE identity (id INTEGER PRIMARY KEY, secret TEXT NOT NULL)`);
legacy.close();

type WireTurn = { id: string; status: string; durationMs?: number };
const wireTurns: WireTurn[] = [
  { id: "confirmed", status: "completed", durationMs: 1 },
  { id: "interrupted", status: "interrupted", durationMs: 0 },
  { id: "legacy-implicit", status: "completed" },
  { id: "unrelated-last-turn", status: "completed", durationMs: 5 },
  { id: "running", status: "inProgress" },
];
let engineReads = 0;
let beforeRead: (() => void | Promise<void>) | undefined;
let enginePath = workspacePath;
let archived = false;
let current: string | undefined = digest(bearer);
let submitted = 0;
await mock.module("../../../src/host/codex/client/appServer.ts", () => ({
  async openAppServer({ purpose }: { purpose: string }) {
    assert.equal(purpose, "thread-history");
    return {
      async request(method: string, params: object) {
        if (method === "thread/list")
          return {
            data: [{ id: threadId, cwd: workspacePath, source: "cli", ephemeral: false }],
            nextCursor: null,
          };
        if (method === "thread/turns/list") {
          const { cursor, limit } = params as { cursor?: string; limit: number };
          const start = Number(cursor ?? 0);
          return {
            data: wireTurns
              .slice()
              .reverse()
              .slice(start, start + limit)
              .map((t) => ({ ...t, itemsView: "full", items: [] })),
            nextCursor: start + limit < wireTurns.length ? String(start + limit) : null,
          };
        }
        assert.equal(method, "thread/read");
        assert.deepEqual(params, { threadId, includeTurns: false });
        engineReads++;
        await beforeRead?.();
        return {
          thread: {
            id: threadId,
            cwd: enginePath,
            ephemeral: false,
            archived: false,
            status: { type: "active" },
            turns: wireTurns,
          },
        };
      },
      async close() {},
    };
  },
}));
const { chatBridge } = await import("../../../src/host/app/mobile/chatBridge.ts");

function start() {
  const commits = operationCommits();
  const bridge = chatBridge(
    {
      getProjectThreads: async () => ({ threads }),
      submitMessage() {
        submitted++;
      },
    },
    {
      savedPaths: () => [workspacePath],
      projectThreads: () => ({
        activeThreadId: threadId,
        threads,
        ...(archived && { overrides: [{ id: threadId, archivedTitle: "Main" }] }),
      }),
    },
    () => {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    receiptPath,
  );
  const desktop = listenChatBridge(key, bridge, 0, async (ticket) => {
    if (!commits.consume(ticket)) throw Error("rejected");
  })!;
  const chats = sharedChats(() => current, localBridge(key, desktop.port, commits));
  const session = pairing("Recovery fixture", origin, {
    get: () => current,
    set: (value) => {
      current = value;
    },
    clear: () => {
      current = undefined;
    },
  });
  const relay = serveChats(
    0,
    origin,
    chats,
    pairingApi(
      session,
      () => {},
      Date.now,
      (req, token) => chats.http(req, token),
    ),
  );
  return {
    bridge,
    desktopUrl: desktop.url.origin,
    url: relay.url.origin,
    async stop() {
      await relay.stop(true);
      await desktop.stop(true);
      await bridge.close();
    },
  };
}

let host = start();
const request = (path: string, body?: object, token = bearer) =>
  fetch(`${host.url}/v1/${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
async function list() {
  const { projects } = (await (await request("projects")).json()) as { projects: { id: string }[] };
  const { threads: rows } = (await (
    await request(`projects/${projects[0].id}/threads`)
  ).json()) as { threads: { id: string }[] };
  return rows.map(({ id }) => id);
}
const BunSocket = WebSocket as unknown as new (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocket;
function watch(route: string, op: string) {
  const terminal = Promise.withResolvers<{ code: number; frames: Progress[] }>();
  const frames: Progress[] = [];
  const socket = new BunSocket(`${host.url.replace("http:", "ws:")}/v1/threads/${route}/live`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  socket.onopen = () => socket.send(JSON.stringify({ type: "watch", op }));
  socket.onmessage = ({ data }) => frames.push(JSON.parse(String(data)));
  socket.onclose = ({ code }) => terminal.resolve({ code, frames });
  return terminal.promise;
}
const snapshot = (status: Progress["status"], accepted = false) => ({
  status,
  reply: "",
  ...(accepted && { turnAccepted: true }),
});

try {
  const [route, other] = await list();
  const send = (op: string, text = "same prompt") =>
    request(`threads/${route}/messages`, { op, text });
  const poll = (op: string, target = route, token = bearer) =>
    request(`threads/${target}/operations/${op}`, undefined, token);
  const id = (label: string) => `fixture-mobile-op-${label}`;
  const internal = (op: string) => digest(`${route}:${op}`);
  const remember = (op: string, turnId: string, thread = threadId) =>
    host.bridge.observe({
      requestId: internal(op),
      workspacePath,
      event: { type: "turn", threadId: thread, turnId },
    });
  const check = async (op: string, status: Progress["status"], accepted = false) => {
    const response = await poll(op);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), snapshot(status, accepted));
  };
  const confirmed = id("confirmed");
  const interrupted = id("interrupted");
  const lost = id("lost");
  const conflict = id("conflict");
  const implicit = id("implicit");
  const running = id("running");
  const ignored = id("ignored");
  const neverPosted = id("never-posted");
  for (const op of [confirmed, interrupted, lost, implicit, running, ignored, conflict]) {
    assert.deepEqual(await (await send(op)).json(), snapshot("pending"));
  }
  remember(conflict, "confirmed");
  const conflictError = {
    type: "error",
    message: "",
    recoveryStatus: "unknown",
    [terminalConflict]: true,
  } as const;
  host.bridge.observe({ requestId: internal(conflict), workspacePath, event: conflictError });
  await check(conflict, "unknown", true);
  remember(confirmed, "interrupted", otherThread);
  remember(confirmed, "confirmed");
  remember(confirmed, "interrupted");
  remember(interrupted, "interrupted");
  remember(lost, "missing-from-history");
  remember(implicit, "legacy-implicit");
  remember(running, "running");
  remember(ignored, "confirmed", otherThread);
  await check(confirmed, "pending", true);
  assert.equal(engineReads, 0);
  await host.stop();

  const db = new Database(receiptPath);
  const original = db
    .query("SELECT route, signature FROM operations WHERE op=?")
    .get(internal(confirmed)) as { route: string; signature: string };
  const legacyOperation = id("old-positional-insert");
  db.run("INSERT INTO operations VALUES (?, ?, ?, 'pending', NULL)", [
    internal(legacyOperation),
    original.route,
    original.signature,
  ]);
  assert.deepEqual(
    db.query("SELECT turnId FROM operation_turns WHERE op=?").get(internal(confirmed)),
    { turnId: "confirmed" },
  );
  db.close();

  host = start();
  assert.deepEqual(await list(), [route, other]);
  // The relay scopes external IDs by share, so the other thread sees an absent op.
  assert.deepEqual(await (await poll(confirmed, other)).json(), snapshot("unknown"));
  const [project] = (await host.bridge.dispatch({ action: "projects" })) as { id: string }[];
  const [, otherRoute] = (await host.bridge.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const mismatch = await fetch(`${host.desktopUrl}/chat`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify({ action: "progress", route: otherRoute.id, op: internal(confirmed) }),
  });
  assert.equal(mismatch.status, 409);
  assert.equal((await poll(neverPosted, "cccccccc-cccc-4ccc-accc-cccccccccccc")).status, 404);
  assert.equal((await poll(neverPosted, route, "b".repeat(43))).status, 403);
  assert.equal((await poll("invalid", route)).status, 404);
  await check(neverPosted, "unknown");
  const absentWatch = await watch(route, neverPosted);
  assert.notEqual(absentWatch.code, 1000);
  assert.deepEqual(absentWatch.frames, []);
  await check(legacyOperation, "unknown");
  await check(conflict, "unknown", true);
  assert.deepEqual(await watch(route, conflict), {
    code: 1000,
    frames: [snapshot("unknown", true)],
  });
  assert.deepEqual(await (await send(conflict)).json(), snapshot("unknown", true));
  await check(ignored, "unknown");
  assert.equal(engineReads, 0);

  await check(confirmed, "completed", true);
  assert.deepEqual(await watch(route, interrupted), {
    code: 1000,
    frames: [snapshot("interrupted", true)],
  });
  await check(lost, "unknown", true);
  await check(implicit, "unknown", true);
  await check(running, "pending", true);
  assert.deepEqual((await watch(route, running)).frames, [snapshot("pending", true)]);

  wireTurns[4] = { id: "running", status: "failed", durationMs: 2 };
  enginePath = join(workspacePath, "other-project");
  await check(running, "unknown", true);
  enginePath = workspacePath;
  beforeRead = () => {
    archived = true;
  };
  assert.equal((await poll(running)).status, 409);
  archived = false;
  beforeRead = () => {
    current = undefined;
  };
  assert.equal((await poll(running)).status, 403);
  current = digest(bearer);
  beforeRead = undefined;
  await check(running, "failed", true);

  const verifiedReads = engineReads;
  await check(confirmed, "completed", true);
  assert.equal(engineReads, verifiedReads);
  assert.deepEqual(await (await send(confirmed)).json(), snapshot("completed", true));
  assert.notEqual((await send(confirmed, "another payload")).status, 200);
  assert.equal(submitted, 7);
  const verified = new Database(receiptPath);
  assert.equal(
    verified.query("SELECT 1 FROM operations WHERE op=?").get(internal(neverPosted)),
    null,
  );
  assert.deepEqual(
    verified.query("SELECT route, signature FROM operations WHERE op=?").get(internal(confirmed)),
    original,
  );
  verified.close();
} finally {
  await host.stop();
  await rm(workspacePath, { recursive: true, force: true });
}
