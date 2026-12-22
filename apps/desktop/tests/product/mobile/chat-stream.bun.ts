import { Database } from "bun:sqlite";
import { catalogGrant } from "../../../../mobile-server/src/pairing/catalogGrant.ts";
import assert from "node:assert/strict";
import { chatBridge } from "../../../src/host/app/mobile/chatBridge.ts";
import { listenChatBridge } from "../../../src/host/app/mobile/listenChatBridge.ts";
import { localBridge } from "../../../../mobile-server/src/desktop/loopback.ts";
import { sharedChats } from "../../../../mobile-server/src/chats/shares.ts";
import { serveChats } from "../../../../mobile-server/src/phone/socket.ts";
import { digest, pairing } from "../../../../mobile-server/src/pairing/session.ts";
import { operationCommits } from "../../../../mobile-server/src/desktop/operationCommits.ts";
import { pairingAdmin } from "../../../../mobile-server/src/pairing/admin.ts";
import { pairingApi } from "../../../../mobile-server/src/phone/http.ts";
import { createMobilePairingControl } from "../../../src/host/app/mobile/pairingControl.ts";
import { type MobileApproval, type Progress } from "@codexbun/mobile-protocol/chats";
import {
  computerApprovalSessionVersionHeader,
  computerApprovalVersionHeader,
  legacyComputerApprovalWireVersion,
  computerApprovalWireVersion,
} from "@codexbun/mobile-protocol/computerApproval";
const route = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
  path = "/demo",
  key = "a".repeat(64),
  token = "a".repeat(43);
let expectedFull = false;
let hostFull = true;
let submitted = 0,
  requestId = "";
let fileDecision = "";
const commandDecisions: string[] = [];
const controls: string[] = [];
const commits = operationCommits();
let beforeCommit: (() => void | Promise<void>) | undefined;
const bridge = chatBridge(
  {
    fullAccessAvailable: () => hostFull,
    readThreadPermission: async () => "full-access",
    getProjectThreads: async () => ({ threads: [{ id: route, title: "Demo" }] }),
    async steerTurn(target) {
      assert.deepEqual(target, {
        workspacePath: path,
        threadId: route,
        turnId: "1",
        requestId,
        text: "extra",
      });
      controls.push("steer");
    },
    async interruptTurn(target) {
      assert.deepEqual(target, { workspacePath: path, threadId: route, turnId: "1", requestId });
      controls.push("interrupt");
    },
    decideFileApproval(answer) {
      assert.equal(answer.workspacePath, path);
      assert.equal(answer.threadId, route);
      fileDecision = answer.decision;
    },
    decideCommandApproval(answer) {
      assert.equal(answer.workspacePath, path);
      assert.equal(answer.threadId, route);
      assert.equal(answer.requestId, "computer-request");
      assert.deepEqual(answer.computerApproval, { version: 1, scope: "once" });
      commandDecisions.push(answer.decision);
    },
    submitMessage(v, _origin, commit) {
      requestId = v.requestId;
      assert.equal(v.permissionMode, expectedFull ? "full-access" : "read-only");
      if (expectedFull) assert.deepEqual(v.options, { model: "demo", effort: "high" });
      assert.ok(commit);
      void commit().then(
        () => submitted++,
        () => {
          bridge.observe({
            workspacePath: path,
            requestId: v.requestId,
            event: { type: "error", message: "Pairing permission changed" },
          });
        },
      );
    },
  },
  {
    savedPaths: () => [path],
    projectThreads: () => ({ activeThreadId: route, threads: [{ id: route, title: "Demo" }] }),
  },
  () => {},
  undefined,
  undefined,
  async () => [{ id: "demo", label: "Demo", efforts: ["high"] }],
);
const db = new Database(":memory:");
const grants = catalogGrant(db);
db.run("INSERT INTO grant_v1 VALUES(1,?)", [digest("legacy")]);
assert.equal(grants.get(), undefined);
assert.equal(grants.active(), undefined);
grants.set(digest(token));
assert.equal(grants.active(), digest(token));
grants.enable(false);
assert.equal(catalogGrant(db).active(), undefined);
grants.enable(true);
const origin = "https://example.test";
const session = pairing("Test PC", origin, grants);
const admin = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: pairingAdmin(session, grants, key, "Test PC", { consumeCommit: commits.consume }),
});
const { commitOperation } = createMobilePairingControl({
  CODEXBUN_MOBILE_BRIDGE_KEY: key,
  MOBILE_PAIR_ADMIN_PORT: String(admin.port),
});
const desktop = listenChatBridge(key, bridge, 0, async (ticket) => {
  await beforeCommit?.();
  await commitOperation(ticket);
})!;
const chats = sharedChats(
  grants.active,
  localBridge(key, desktop.port, commits),
  grants.allowsFull,
  grants.permissions,
);
const server = serveChats(
  0,
  origin,
  chats,
  pairingApi(
    session,
    () => {},
    Date.now,
    (req, bearer) => chats.http(req, bearer),
  ),
  session.watchHost,
);
const BunSocket = WebSocket as unknown as new (
  url: string,
  options: { headers: Record<string, string> },
) => WebSocket;
try {
  const presenceUrl = server.url.origin + "/v1/host/live";
  assert.equal(
    (await fetch(presenceUrl, { headers: { Authorization: "Bearer wrong" } })).status,
    403,
  );
  const presence = new BunSocket(presenceUrl.replace("http:", "ws:"), {
    headers: { authorization: "Bearer " + token },
  });
  const presenceClosed = new Promise<number>((resolve) => {
    presence.onclose = (e) => resolve(e.code);
  });
  const hello = await new Promise<string>((resolve, reject) => {
    presence.onmessage = (e) => resolve(String(e.data));
    presence.onerror = () => reject(Error("Host subscription failed"));
  });
  assert.deepEqual(JSON.parse(hello), { host: "Test PC" });
  const list = async (path: string) =>
    (await chats.http(new Request(origin + path), token)).json() as Promise<
      Record<string, { id: string }[]>
    >;
  const [project] = (await list("/v1/projects")).projects;
  const [thread] = (await list(`/v1/projects/${project.id}/threads`)).threads;
  const review = (body?: object, currentComputerApproval: boolean | "legacy" = false) =>
    chats.http(
      new Request(origin + "/v1/threads/" + thread.id + "/approvals", {
        method: body ? "POST" : "GET",
        headers: {
          "content-type": "application/json",
          ...(currentComputerApproval && {
            [computerApprovalVersionHeader]: String(legacyComputerApprovalWireVersion),
            ...(currentComputerApproval === true && {
              [computerApprovalSessionVersionHeader]: String(computerApprovalWireVersion),
            }),
          }),
        },
        body: body && JSON.stringify(body),
      }),
      token,
    );
  const fileKey = crypto.randomUUID();
  bridge.observe({
    workspacePath: path,
    requestId: "existing-turn",
    event: {
      type: "fileApprovalRequested",
      approvalKey: fileKey,
      threadId: route,
      turnId: "t",
      itemId: "i",
      reason: null,
      changes: [{ operation: "add", path: "sample", diff: "+sample" }],
    },
  });
  assert.equal((await review()).status, 403);
  grants.updatePermission({
    bindingId: digest(token),
    permission: "approveRequests",
    enabled: true,
  });
  const rows = (await (await review()).json()) as { id: string; details: string }[];
  assert.equal(rows[0].id, fileKey);
  assert.equal((await review({ id: fileKey, decision: "acceptForSession" })).status, 409);
  assert.match(rows[0].details, /\+sample/);
  beforeCommit = () => {
    grants.updatePermission({
      bindingId: digest(token),
      permission: "approveRequests",
      enabled: false,
    });
  };
  assert.equal((await review({ id: fileKey, decision: "accept" })).status, 409);
  assert.equal(fileDecision, "");
  beforeCommit = undefined;
  grants.updatePermission({
    bindingId: digest(token),
    permission: "approveRequests",
    enabled: true,
  });
  assert.equal((await review({ id: fileKey, decision: "decline" })).status, 200);
  assert.equal(fileDecision, "decline");
  assert.equal((await review({ id: fileKey, decision: "accept" })).status, 409);
  const plugin = bridge.approvals.reviewPlugin(
    path,
    route,
    "plugin arguments",
    new AbortController().signal,
    undefined,
    undefined,
    true,
  );
  const [pluginRow] = (await (await review()).json()) as { id: string }[];
  assert.equal((await review({ id: pluginRow.id, decision: "allowSimilar" })).status, 409);
  assert.equal((await review({ id: pluginRow.id, decision: "acceptForSession" })).status, 200);
  assert.equal(await plugin, "session");
  const scoped = crypto.randomUUID();
  bridge.observe({
    workspacePath: path,
    requestId: "computer-request",
    event: {
      type: "commandApprovalRequested",
      approvalKey: scoped,
      threadId: route,
      turnId: "computer-review",
      itemId: "computer-action",
      reason: "允许发送可见内容给模型？",
      command: "浏览网页",
      cwd: path,
      hasRuleSuggestion: false,
      computerApproval: {
        version: 1,
        target: "项目页",
        recipient: "Fixture model",
        capabilities: ["read"],
        scopes: ["once", "session"],
      },
    },
  });
  const legacy = (await (await review()).json()) as MobileApproval[];
  assert.equal(legacy[0].id, scoped);
  assert.equal(legacy[0].desktopOnly, true);
  const updated = (await (await review(undefined, true)).json()) as MobileApproval[];
  assert.deepEqual(updated[0].computerApproval?.scopes, ["once", "session"]);
  const legacyV2 = (await (await review(undefined, "legacy")).json()) as MobileApproval[];
  assert.deepEqual(legacyV2[0].computerApproval?.scopes, ["once"]);
  assert.equal(
    (
      await review(
        {
          id: scoped,
          decision: "computerApproval",
          computerApproval: { version: 1, scope: "session" },
        },
        "legacy",
      )
    ).status,
    400,
  );
  const scope = {
    id: scoped,
    decision: "computerApproval",
    computerApproval: { version: 1, scope: "once" },
  };
  assert.equal((await review(scope)).status, 400);
  assert.equal((await review({ id: scoped, decision: "acceptForSession" }, true)).status, 409);
  assert.equal((await review({ id: scoped, decision: "accept" }, true)).status, 409);
  const setApproval = (enabled: boolean) =>
    grants.updatePermission({ bindingId: digest(token), permission: "approveRequests", enabled });
  setApproval(false);
  assert.equal((await review(undefined, true)).status, 403);
  assert.equal((await review(scope, true)).status, 403);
  assert.deepEqual(commandDecisions, []);
  setApproval(true);
  assert.equal((await review(scope, true)).status, 200);
  assert.equal((await review(scope, true)).status, 409);
  assert.deepEqual(commandDecisions, ["accept"]);
  const url = server.url.origin + `/v1/threads/${thread.id}/live`,
    op = "stream-test-receipt";
  for (const headers of [
    { authorization: "Bearer wrong", origin },
    { authorization: `Bearer ${token}`, origin: "https://invalid.test" },
  ])
    assert.equal((await fetch(url, { headers })).status, 403);
  const currentApprovalHeaders = {
    [computerApprovalVersionHeader]: String(legacyComputerApprovalWireVersion),
    [computerApprovalSessionVersionHeader]: String(computerApprovalWireVersion),
  };
  const connect = async (frame: object, approvalHeaders = {}) => {
    const ws = new BunSocket(url.replace("http:", "ws:"), {
        headers: { authorization: `Bearer ${token}`, origin, ...approvalHeaders },
      }),
      seen: Progress[] = [];
    const closed = new Promise<number>((r) => {
      ws.onclose = (e) => r(e.code);
    });
    ws.onmessage = (e) => seen.push(JSON.parse(String(e.data)));
    ws.onopen = () => ws.send(JSON.stringify(frame));
    const wait = async (reply: string, status: Progress["status"]) => {
      for (let i = 0; i < 200; i++) {
        if (seen.some((p) => p.reply === reply && p.status === status)) return;
        await Bun.sleep(10);
      }
      throw Error(`Missing ${status} snapshot`);
    };
    return { ws, seen, closed, wait };
  };
  const catalog = await chats.http(new Request(origin + "/v1/catalog"), token);
  assert.deepEqual(await catalog.json(), {
    models: [{ id: "demo", label: "Demo", efforts: ["high"] }],
    allowFull: false,
    otherModes: false,
    attachments: true,
    attachmentChunks: true,
  });
  const elevated = {
    type: "send",
    op: op + "full",
    text: "test",
    options: { permissionMode: "full-access", model: "demo", effort: "high" },
  };
  assert.equal(await (await connect(elevated)).closed, 1008);
  assert.equal(submitted, 0);
  const a = await connect({ type: "send", op, text: "demo" });
  await a.wait("", "pending");
  const emit = (text: string) =>
    bridge.observe({
      workspacePath: path,
      requestId,
      event: { type: "delta", turnId: "1", threadId: route, itemId: "i", text },
    });
  bridge.observe({
    workspacePath: path,
    requestId,
    event: { type: "turn", turnId: "1", threadId: route },
  });
  bridge.observe({
    workspacePath: path,
    requestId,
    event: {
      threadId: route,
      turnId: "1",
      itemId: "tool",
      type: "commandCompleted",
      command: "demo",
      cwd: "/private",
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "done",
    },
  });
  bridge.observe({
    workspacePath: path,
    requestId,
    event: {
      type: "commandApprovalClosed",
      threadId: route,
      turnId: "1",
      itemId: "session-approval",
      approvalKey: crypto.randomUUID(),
      computerApprovalReceipt: {
        version: 1,
        target: "Music",
        capabilities: ["read"],
        decision: "approved",
        scope: "session",
      },
    },
  });
  emit("半");
  await a.wait("半", "pending");
  const sessionActivity = (snapshot: Progress | undefined) =>
    snapshot?.timeline?.find((line) => line.role === "activity" && line.text.includes("Music"));
  const oldActivity = sessionActivity(a.seen.at(-1));
  assert.match(oldActivity?.text ?? "", /已批准（本会话）/);
  assert.ok(oldActivity && !("computerApprovalReceipt" in oldActivity));
  assert.equal(a.seen.at(-1)?.commands?.[0].output, "done");
  assert.equal(a.seen.at(-1)?.controlMode, "read-only");
  for (const action of ["steer", "steer", "interrupt"]) {
    const answer = await chats.http(
      new Request(origin + `/v1/threads/${thread.id}/operations/${op}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "read-only",
          id: "control-0000000000-" + action,
          action,
          ...(action === "steer" && { text: "extra" }),
        }),
      }),
      token,
    );
    assert.deepEqual(await answer.json(), { accepted: true });
  }
  assert.deepEqual(controls, ["steer", "interrupt"]);
  assert.ok(!JSON.stringify(a.seen).includes("/private"));
  a.ws.close();
  await a.closed;
  emit("句");
  const receiptResponse = await fetch(
    server.url.origin + `/v1/threads/${thread.id}/operations/${op}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  assert.equal(receiptResponse.status, 200);
  assert.equal(receiptResponse.headers.get("cache-control"), "no-store");
  const httpProgress = (await receiptResponse.json()) as Progress;
  assert.equal(httpProgress.status, "pending");
  assert.equal(httpProgress.reply, "半句");
  const oldPoll = sessionActivity(httpProgress);
  assert.ok(oldPoll && !("computerApprovalReceipt" in oldPoll));
  const currentReceipt = await fetch(
    server.url.origin + `/v1/threads/${thread.id}/operations/${op}`,
    {
      headers: { authorization: `Bearer ${token}`, ...currentApprovalHeaders },
    },
  );
  const currentPoll = sessionActivity((await currentReceipt.json()) as Progress);
  assert.equal(
    currentPoll?.role === "activity" && currentPoll.computerApprovalReceipt?.scope,
    "session",
  );
  assert.equal(submitted, 1);
  const b = await connect({ type: "watch", op }, currentApprovalHeaders);
  await b.wait("半句", "pending");
  const currentActivity = sessionActivity(b.seen.at(-1));
  assert.equal(
    currentActivity?.role === "activity" && currentActivity.computerApprovalReceipt?.scope,
    "session",
  );
  bridge.observe({
    workspacePath: path,
    requestId,
    event: { type: "completed", turnId: "1", threadId: route },
  });
  await b.wait("半句", "completed");
  assert.equal(await b.closed, 1000);
  grants.set(digest(token), true);
  hostFull = false;
  const disabledCatalog = await chats.http(new Request(origin + "/v1/catalog"), token);
  assert.equal((await disabledCatalog.json()).allowFull, false);
  const denied = await connect({ ...elevated, op: op + "-blocked" });
  assert.equal(await denied.closed, 1000);
  assert.equal(denied.seen.at(-1)?.failureReason, "permission-changed");
  const staleOp = op + "-saved";
  const stale = await connect({
    ...elevated,
    op: staleOp,
    options: { ...elevated.options, followSessionPermission: true },
  });
  assert.equal(await stale.closed, 1000);
  const rejection = {
    status: "failed",
    reply: "",
    failureReason: "permission-changed",
    submissionRejected: true,
  };
  assert.deepEqual(stale.seen.at(-1), rejection);
  const receipt = await chats.http(
    new Request(origin + `/v1/threads/${thread.id}/operations/${staleOp}`),
    token,
  );
  assert.equal(receipt.status, 200);
  assert.deepEqual(await receipt.json(), rejection);
  assert.equal(submitted, 1);
  assert.equal(grants.allowsFull(digest(token)), true);
  hostFull = true;
  const restoredCatalog = await chats.http(new Request(origin + "/v1/catalog"), token);
  assert.equal((await restoredCatalog.json()).allowFull, true);
  expectedFull = true;
  const invalidEffort = {
    op: elevated.op + "-invalid-effort",
    text: elevated.text,
    options: { ...elevated.options, effort: "invalid" },
  };
  const invalidReceipt = { status: "failed", reply: "", submissionRejected: true };
  const invalid = await chats.http(
    new Request(origin + `/v1/threads/${thread.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(invalidEffort),
    }),
    token,
  );
  assert.equal(invalid.status, 200);
  assert.deepEqual(await invalid.json(), invalidReceipt);
  const invalidReplay = await connect({ type: "send", ...invalidEffort });
  assert.equal(await invalidReplay.closed, 1000);
  assert.deepEqual(invalidReplay.seen, [invalidReceipt]);
  const invalidWatch = await connect({ type: "watch", op: invalidEffort.op });
  assert.equal(await invalidWatch.closed, 1000);
  assert.deepEqual(invalidWatch.seen, [invalidReceipt]);
  beforeCommit = () => {
    grants.updatePermission({ bindingId: digest(token), permission: "allowFull", enabled: false });
  };
  const revoked = await connect({ ...elevated, op: elevated.op + "-revoked-before-commit" });
  assert.equal(await revoked.closed, 1000);
  assert.deepEqual(revoked.seen.at(-1), rejection);
  beforeCommit = undefined;
  grants.updatePermission({ bindingId: digest(token), permission: "allowFull", enabled: true });
  assert.equal(submitted, 1);
  const recoveryCases = [
    ["completed", "completed"],
    ["interrupted", "interrupted"],
    ["failed", "failed"],
    ["unknown", "unknown"],
    ["running", "unknown"],
  ] as const;
  for (const [recoveryStatus, status] of recoveryCases) {
    const mobileOp = op + "-recovery-" + recoveryStatus;
    const progress = await connect({ ...elevated, op: mobileOp });
    await progress.wait("", "pending");
    bridge.observe({
      workspacePath: path,
      requestId,
      event: { type: "turn", turnId: "1", threadId: route },
    });
    bridge.observe({
      workspacePath: path,
      requestId,
      event: { type: "error", recoveryStatus, message: "Lost the original turn receipt" },
    });
    assert.equal(await progress.closed, 1000);
    assert.deepEqual(progress.seen.at(-1), { status, reply: "", turnAccepted: true });
    const watch = await connect({ type: "watch", op: mobileOp });
    assert.equal(await watch.closed, 1000);
    assert.deepEqual(watch.seen, [{ status, reply: "", turnAccepted: true }]);
  }
  assert.equal(submitted, 1 + recoveryCases.length);
  const c = await connect(elevated);
  await c.wait("", "pending");
  session.revoke();
  chats.clear();
  assert.equal(await presenceClosed, 1008);
  assert.equal(await c.closed, 1008);
  assert.equal(submitted, 2 + recoveryCases.length);
} finally {
  await server.stop(true);
  await desktop.stop(true);
  await admin.stop(true);
  db.close();
}
