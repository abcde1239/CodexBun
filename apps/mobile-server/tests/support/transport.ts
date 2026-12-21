import type { View } from "@codexbun/mobile-protocol";
// Runs under the same Bun HTTP/WebSocket runtime as the deployable service.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";
import type { Progress } from "@codexbun/mobile-protocol/chats";
import { chatBridge } from "../../../desktop/src/host/app/mobile/chatBridge.ts";
import { listenChatBridge } from "../../../desktop/src/host/app/mobile/listenChatBridge.ts";
import { sharedChats } from "../../src/chats/shares.ts";
import { localBridge } from "../../src/desktop/loopback.ts";
import { operationCommits } from "../../src/desktop/operationCommits.ts";
import { catalogGrant } from "../../src/pairing/catalogGrant.ts";
import { pairing } from "../../src/pairing/session.ts";
import { pairingApi } from "../../src/phone/http.ts";
import { serveChats } from "../../src/phone/socket.ts";
import { serveMobile } from "../../src/serve.ts";
// Bun supports authorization headers on its WebSocket constructor.
const BunWebSocket = WebSocket as unknown as new (
  url: string | URL,
  options: { headers: Record<string, string> },
) => WebSocket;

if (process.argv.includes("--chat-reconnect")) await chatReconnect();
else await snapshotTransport();

async function snapshotTransport() {
  const host = randomBytes(32).toString("hex"),
    reader = randomBytes(32).toString("hex");
  const server = serveMobile(import.meta.dir, 0, host, reader),
    addr = server.url.origin;
  const req = (path: string, k: string) =>
    fetch(addr + path, { headers: { authorization: `Bearer ${k}` } });
  try {
    for (const [path, token, status] of [
      ["/api/status", "", 403],
      ["/api/status", host, 403],
      ["/host", reader, 403],
      ["/host", host, 426],
    ] as const)
      assert.equal((await req(path, token)).status, status);
    const read = async () => {
      const r = await req("/api/status", reader);
      assert.equal(r.status, 200);
      return (await r.json()) as View;
    };
    assert.equal((await read()).snapshot, null);
    const ws = new BunWebSocket(addr.replace("http:", "ws:") + "/host", {
      headers: { authorization: `Bearer ${host}` },
    });
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("Upgrade failed"));
    });
    const s = {
      shareId: crypto.randomUUID(),
      revision: 1,
      state: "running",
      updatedAt: Date.now(),
      device: "PC",
      task: "demo",
    };
    ws.send(JSON.stringify(s));
    async function waitOnline(online: boolean) {
      for (let i = 0; i < 100; i++) {
        const view = await read();
        if (view.online === online && view.snapshot) {
          assert.deepEqual(view.snapshot, s);
          return;
        }
        await Bun.sleep(10);
      }
      assert.fail("Status did not converge");
    }
    await waitOnline(true);
    ws.close();
    await waitOnline(false);
  } finally {
    await server.stop(true);
  }
}

async function chatReconnect() {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "codexbun-chat-transport-")));
  const threadId = randomUUID();
  const threads = [{ id: threadId, title: "Reconnect" }];
  const key = randomBytes(32).toString("hex");
  const db = new Database(":memory:");
  const grants = catalogGrant(db);
  const origin = "https://phone.example.test";
  const session = pairing("Fixture PC", origin, grants);
  const commits = operationCommits();
  const dispatched: string[] = [];
  const submittedText: string[] = [];
  const submissionTasks: Promise<void>[] = [];
  const accepted = Promise.withResolvers<void>();
  const lostResponse = Promise.withResolvers<void>();
  const releaseResponse = Promise.withResolvers<void>();
  const startBridge = () =>
    chatBridge(
      {
        getProjectThreads: async () => ({ threads }),
        submitMessage(input, _origin, commit) {
          assert.ok(commit);
          const checkpoint = commit().then(() => {
            dispatched.push(input.requestId);
            submittedText.push(input.text);
            if (input.text !== "uncertain") {
              for (const type of ["turn", "completed"] as const)
                bridge.observe({
                  workspacePath: workspace,
                  requestId: input.requestId,
                  event: { type, threadId, turnId: "fixture-turn" },
                });
              accepted.resolve();
            }
          });
          submissionTasks.push(checkpoint);
        },
      },
      {
        savedPaths: () => [workspace],
        projectThreads: () => ({ activeThreadId: threadId, threads }),
      },
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      join(workspace, "operations.sqlite"),
    );
  let bridge = startBridge();
  // The loopback server mirrors the desktop app's commit callback, and keeps
  // its address while the desktop receipt database is reopened below.
  const desktop = listenChatBridge(
    key,
    {
      dispatch: (...args) => bridge.dispatch(...args),
      stream: (route, op, signal, version) => bridge.stream(route, op, signal, version),
      close: () => bridge.close(),
      observe: (event) => bridge.observe(event),
      get approvals() {
        return bridge.approvals;
      },
    },
    0,
    async (ticket) => {
      if (!commits.consume(ticket)) throw new Error("rejected");
    },
  );
  assert.ok(desktop);
  const chats = sharedChats(grants.active, localBridge(key, desktop.port, commits));
  let holdNextPost = true;
  const routeRequest = pairingApi(
    session,
    () => {},
    Date.now,
    (req, bearer) => chats.http(req, bearer),
  );
  const phone = serveChats(
    0,
    origin,
    chats,
    async (req) => {
      const hold = holdNextPost && req.method === "POST" && req.url.endsWith("/messages");
      if (hold) holdNextPost = false;
      const response = await routeRequest(req);
      if (hold) {
        lostResponse.resolve();
        await releaseResponse.promise;
      }
      return response;
    },
    session.watchHost,
  );
  let bearer: string | undefined;
  async function request<T>(
    path: string,
    {
      body,
      token = bearer,
      status = 200,
      signal,
      method = body ? "POST" : "GET",
    }: {
      body?: object;
      token?: string;
      status?: number;
      signal?: AbortSignal;
      method?: string;
    } = {},
  ): Promise<T> {
    const response = await fetch(new URL("/v1/" + path, phone.url), {
      method,
      headers: {
        [protocolHeader]: protocolRange,
        ...(token && { authorization: "Bearer " + token }),
        ...(body && { "content-type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal,
    });
    assert.equal(response.status, status, method + " " + path);
    return response.json() as Promise<T>;
  }
  async function discover() {
    const { projects } = await request<{ projects: { id: string }[] }>("projects");
    const directory = await request<{ threads: { id: string }[] }>(
      `projects/${projects[0]!.id}/threads`,
    );
    return `threads/${directory.threads[0]!.id}`;
  }
  async function watch(thread: string, op: string) {
    const url = new URL(`/v1/${thread}/live`, phone.url);
    url.protocol = "ws:";
    return new Promise<Progress>((resolve, reject) => {
      const ws = new BunWebSocket(url, {
        headers: { authorization: "Bearer " + bearer, [protocolHeader]: protocolRange },
      });
      ws.onopen = () => ws.send(JSON.stringify({ type: "watch", op }));
      ws.onmessage = ({ data }) => {
        try {
          resolve(JSON.parse(String(data)));
        } catch (error) {
          reject(error);
        }
        ws.close();
      };
      ws.onerror = () => reject(new Error("Reconnect failed"));
      ws.onclose = (event) =>
        reject(new Error(`Socket closed without a receipt (${event.code}, ${op})`));
    });
  }
  try {
    const claim = await request<{ short: string; ticket: string }>("claim", {
      body: { invite: session.invite().invite },
      status: 201,
    });
    assert.equal(session.approve(claim.short), true);
    bearer = (await request<{ token: string }>("poll", { method: "POST", token: claim.ticket }))
      .token;
    const thread = await discover();
    const first = { op: randomUUID(), text: "字".repeat(32768) };
    const disconnect = new AbortController();
    const post = request<Progress>(thread + "/messages", {
      body: first,
      signal: disconnect.signal,
    });
    const aborted = assert.rejects(post, { name: "AbortError" });
    // Desktop dispatch and a completed receipt already exist, but the phone
    // disconnects before receiving the deliberately withheld HTTP response.
    await Promise.all([accepted.promise, lostResponse.promise]);
    disconnect.abort();
    await aborted;
    releaseResponse.resolve();
    assert.equal((await watch(thread, first.op)).status, "completed");
    assert.equal(
      (await request<Progress>(thread + "/messages", { body: first })).status,
      "completed",
    );
    assert.equal(dispatched.length, 1);
    assert.deepEqual(submittedText, [first.text]);

    const pending = { op: randomUUID(), text: "uncertain" };
    assert.equal(
      (await request<Progress>(thread + "/messages", { body: pending })).status,
      "pending",
    );
    await Promise.all(submissionTasks);
    assert.equal(dispatched.length, 2);
    // An already reserved operation must not exhaust the 256 outstanding commit slots.
    for (let n = 0; n < 257; n++) {
      assert.equal(
        (await request<Progress>(thread + "/messages", { body: pending })).status,
        "pending",
      );
    }
    await bridge.close();
    bridge = startBridge();
    assert.equal(await discover(), thread);
    assert.deepEqual(await watch(thread, pending.op), { status: "unknown", reply: "" });
    assert.deepEqual(await request<Progress>(`${thread}/operations/${pending.op}`), {
      status: "unknown",
      reply: "",
    });
    assert.deepEqual(await request<Progress>(thread + "/messages", { body: pending }), {
      status: "unknown",
      reply: "",
    });
    await request(thread + "/messages", {
      body: { ...pending, text: "different payload" },
      status: 409,
    });
    assert.deepEqual(await request<Progress>(`${thread}/operations/${randomUUID()}`), {
      status: "unknown",
      reply: "",
    });
    await Promise.all(submissionTasks);
    assert.equal(dispatched.length, 2);
  } finally {
    releaseResponse.resolve();
    await phone.stop(true);
    await desktop.stop(true);
    await bridge.close();
    db.close();
    await rm(workspace, { recursive: true, force: true });
  }
}
