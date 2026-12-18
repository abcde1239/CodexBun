import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { protocolHeader, protocolRange } from "@codexbun/mobile-protocol/pairing";
import { createCommandApprovals } from "../../../desktop/src/host/codex/turns/commandApprovals.ts";
import { chatBridge } from "../../../desktop/src/host/app/mobile/chatBridge.ts";
import { listenChatBridge } from "../../../desktop/src/host/app/mobile/listenChatBridge.ts";
import { localBridge } from "../../src/desktop/loopback.ts";
import { sharedChats } from "../../src/chats/shares.ts";
import { serveChats } from "../../src/phone/socket.ts";
import { pairingApi } from "../../src/phone/http.ts";
import { catalogGrant } from "../../src/pairing/catalogGrant.ts";
import { digest, pairing } from "../../src/pairing/session.ts";

const workspace = await realpath(await mkdtemp(join(tmpdir(), "codexbun-approval-")));
const threadId = randomUUID();
const threads = [
  { id: threadId, title: "Calculator" },
  { id: randomUUID(), title: "Other" },
];
const command = "使用 Windows 计算器：计算 6 × 7";
const reason = "允许打开 Windows 计算器，向所选模型发送当前数值与可用按钮。";
const db = new Database(":memory:");
const grants = catalogGrant(db);
const origin = "https://phone.example.test";
const session = pairing("Fixture PC", origin, grants);
const key = randomBytes(32).toString("hex");
let commandOwner;
let expectedRoute;
const delivered = [];
const bridge = chatBridge(
  {
    getProjectThreads: async () => ({ threads }),
    submitMessage() {
      assert.fail("A pending desktop approval must not start a mobile turn");
    },
    decideCommandApproval(answer) {
      assert.deepEqual(answer, { ...expectedRoute, decision: answer.decision });
      commandOwner.decide(answer);
      delivered.push(answer.decision);
    },
  },
  { savedPaths: () => [workspace], projectThreads: () => ({ activeThreadId: threadId, threads }) },
  () => {},
);
const desktop = listenChatBridge(key, bridge, 0);
assert.ok(desktop);
const chats = sharedChats(
  grants.active,
  localBridge(key, desktop.port),
  grants.allowsFull,
  grants.permissions,
);
const phone = serveChats(
  0,
  origin,
  chats,
  pairingApi(
    session,
    () => {},
    Date.now,
    (req, token) => chats.http(req, token),
  ),
  session.watchHost,
);
let bearer;
async function request(
  path,
  { body, token = bearer, method = body ? "POST" : "GET", status = 200 } = {},
) {
  const response = await fetch(new URL("/v1/" + path, phone.url), {
    method,
    headers: {
      [protocolHeader]: protocolRange,
      ...(token && { authorization: "Bearer " + token }),
      ...(body && { "content-type": "application/json" }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.equal(response.status, status, method + " " + path);
  return response.json();
}
async function pending() {
  const requestId = randomUUID(),
    turnId = randomUUID(),
    itemId = randomUUID();
  const shown = Promise.withResolvers();
  const replied = Promise.withResolvers();
  commandOwner = createCommandApprovals(workspace, undefined, (event) => {
    bridge.observe({ workspacePath: workspace, requestId, event });
    if (event.type === "commandApprovalRequested") shown.resolve(event.approvalKey);
  });
  commandOwner.bind(turnId);
  commandOwner.request(
    { params: { threadId, turnId, itemId } },
    replied.resolve,
    AbortSignal.timeout(8000),
    threadId,
    { command, reason },
  );
  const id = await shown.promise;
  expectedRoute = {
    workspacePath: workspace,
    requestId,
    threadId,
    turnId,
    itemId,
    approvalKey: id,
  };
  return { id, reply: replied.promise };
}
try {
  // The first desktop approval already exists when the phone pairs and discovers the catalog.
  const first = await pending();
  const claim = await request("claim", { body: { invite: session.invite().invite }, status: 201 });
  assert.equal(session.approve(claim.short), true);
  bearer = (await request("poll", { method: "POST", token: claim.ticket })).token;
  assert.equal((await request("host")).host, "Fixture PC");
  const { projects, permissions } = await request("projects");
  assert.equal(permissions.approveRequests, false);
  const directory = await request(`projects/${projects[0].id}/threads`);
  function endpoint(title) {
    const row = directory.threads.find((entry) => entry.name === title);
    assert.ok(row);
    return `threads/${row.id}/approvals`;
  }
  const target = endpoint("Calculator"),
    other = endpoint("Other");
  const bindingId = digest(bearer);
  function allowApprovals(enabled) {
    assert.equal(
      grants.updatePermission({ bindingId, permission: "approveRequests", enabled }),
      true,
    );
  }
  for (const decision of ["accept", "decline"]) {
    const { id, reply } = decision === "accept" ? first : await pending();
    const body = { id, decision };
    await request(target, { status: 403 });
    await request(target, { body, status: 403 });
    allowApprovals(true);
    assert.equal(grants.permissions(bindingId).allowFull, false);
    await request(target, { token: randomBytes(32).toString("base64url"), status: 403 });
    const [row] = await request(target);
    assert.equal(row.id, id);
    assert.equal(row.kind, "command");
    assert.equal(row.details, [reason, workspace, command].join("\n\n"));
    assert.deepEqual(await request(other), []);
    await request(other, { body, status: 409 });
    await request("threads/" + randomUUID() + "/approvals", { body, status: 404 });
    await request(target, { body: { id, decision: "acceptForSession" }, status: 409 });
    // Removing the device privilege after it read the card must take effect at POST time.
    allowApprovals(false);
    await request(target, { body, status: 403 });
    allowApprovals(true);
    assert.deepEqual(await request(target, { body }), { answered: true });
    assert.equal(await reply, decision);
    await request(target, { body, status: 409 });
    assert.deepEqual(await request(target), []);
    allowApprovals(false);
    commandOwner.close();
  }
  assert.deepEqual(delivered, ["accept", "decline"]);
  session.revoke();
  await request("projects", { status: 403 });
} finally {
  commandOwner?.close();
  await phone.stop(true);
  await desktop.stop(true);
  bridge.close();
  db.close();
  await rmdir(workspace);
}
