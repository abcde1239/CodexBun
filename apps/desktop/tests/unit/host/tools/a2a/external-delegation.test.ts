import { bindExternalChildren } from "@host/workspace/resources/bindExternalChildren.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createExternalDelegations } from "@host/workspace/resources/externalDelegations.ts";
import { connectLocalPeer } from "@host/tools/a2a/localTransport.ts";
import { runLocalTask } from "@host/tools/a2a/localTask.ts";

const target = { port: 40251, bearer: "fixture-only" };
const url = `http://localhost:${target.port}/`;
const working = { statusUpdate: { taskId: "remote", status: { state: "TASK_STATE_WORKING" } } };
const completed = { statusUpdate: { taskId: "remote", status: { state: "TASK_STATE_COMPLETED" } } };
const task = (state: string) => ({ id: "remote", status: { state: `TASK_STATE_${state}` } });
function server(events: object[], modern = true, query?: (method: string) => object) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    if (!options.body)
      return Response.json({
        name: "Peer",
        capabilities: { streaming: true },
        ...(modern
          ? { supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url }] }
          : { url, protocolVersion: "0.3.0" }),
      });
    if (typeof options.body !== "string") throw Error("Expected JSON");
    const { method, id, params } = JSON.parse(options.body);
    calls.push(method);
    const envelope = (result: object) => ({ jsonrpc: "2.0", id, result });
    if (method !== (modern ? "SendStreamingMessage" : "message/stream")) {
      if (params.id !== "remote" || !query) throw Error("offline");
      return Response.json(envelope(query(method)));
    }
    const bytes = new TextEncoder().encode(
      ": heartbeat\r\n\r\n" +
        events.map((e) => `data: ${JSON.stringify(envelope(e))}\r\n\r\n`).join(""),
    );
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
        controller.close();
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
  });
  return calls;
}
function scope(parentThreadId = "parent") {
  const owner = new AbortController();
  const registry = createExternalDelegations({
    parentThreadId,
    lifetime: owner.signal,
    assertCurrent: () => {},
  });
  return { ...registry, owner };
}
afterEach(() => vi.unstubAllGlobals());
test("one confirmed delegation, one parent, no remote control identifiers in child summaries", async () => {
  const artifact = (text: string, append = false) => ({
    artifactUpdate: { taskId: "remote", artifact: { artifactId: "a", parts: [{ text }] }, append },
  });
  const calls = server([working, artifact("合"), artifact("计", true), completed]);
  const a = scope(),
    b = scope("other");
  const { peerId } = await a.register(target);
  expect(a.agents()).toEqual([{ peerId, name: "Peer", protocol: "1.0", streaming: true }]);
  expect(b.agents()).toEqual([]);
  expect(() => b.prepare(peerId, "no")).toThrow();
  const proposal = a.prepare(peerId, "read");
  expect(calls).toEqual([]);
  const { done, delegationId } = proposal.confirm();
  expect(() => proposal.confirm()).toThrow();
  await done;
  expect(a.list()).toMatchObject([
    { source: "a2a", parentThreadId: "parent", state: "completed", result: { text: "合计" } },
  ]);
  expect(JSON.stringify(a.list())).not.toMatch(/fixture-only|"remote"|localhost/);
  expect(b.list()).toEqual([]);
  await expect(b.control(delegationId, "cancel")).rejects.toThrow();
  expect(calls).toEqual(["SendStreamingMessage"]);
  a.forget(delegationId);
  a.unregister(peerId);
});
test("Gemini final input-required preserves streamed answer, not a completed task", async () => {
  const status = (text: string, final = false) => ({
    kind: "status-update",
    taskId: "remote",
    final,
    status: {
      state: final ? "input-required" : "working",
      message: { role: "agent", parts: [{ kind: "text", text }] },
    },
  });
  const calls = server([status("NET=1"), status("19"), status("", true)], false);
  const a = scope();
  const { peerId } = await a.register(target);
  await a.prepare(peerId, "sum").confirm().done;
  expect(a.list()).toMatchObject([{ state: "waiting-input", result: { text: "NET=119" } }]);
  expect(calls).toEqual(["message/stream"]);
});
test("disconnected stream queries a known task once without replaying", async () => {
  const calls = server([working], true, () => ({
    ...task("COMPLETED"),
    artifacts: [{ parts: [{ text: "verified" }] }],
  }));
  const a = scope();
  const { peerId } = await a.register(target);
  await a.prepare(peerId, "sum").confirm().done;
  expect(a.list()).toMatchObject([
    { state: "completed", confirmation: "query", result: { text: "verified" } },
  ]);
  expect(calls).toEqual(["SendStreamingMessage", "GetTask"]);
});
test("without a task id there is neither a resend nor a query", async () => {
  const calls = server([]);
  const a = scope();
  const { peerId } = await a.register(target);
  await a.prepare(peerId, "sum").confirm().done;
  expect(a.list()).toMatchObject([{ state: "unknown", confirmation: "unconfirmed" }]);
  expect(calls).toEqual(["SendStreamingMessage"]);
});
test.each(["CANCELED", "COMPLETED", "WORKING", "offline"])(
  "cancel checked against the remote state %s",
  async (state) => {
    const calls = server([working], true, (method) => {
      if (state === "offline" || (method === "CancelTask" && state !== "CANCELED"))
        throw Error("closed");
      return task(state);
    });
    const stop = new AbortController();
    const peer = await connectLocalPeer(target, stop.signal);
    const result = await runLocalTask(peer, "do", stop.signal, () => stop.abort());
    expect(result.state).toBe(state === "offline" ? "unknown" : state.toLowerCase());
    expect(result.cancelRequested).toBe(true);
    expect(calls).toEqual([
      "SendStreamingMessage",
      "CancelTask",
      ...(state === "CANCELED" ? [] : ["GetTask"]),
    ]);
  },
);
test("foreign task update fails closed", async () => {
  const calls = server([working, { statusUpdate: { ...completed.statusUpdate, taskId: "other" } }]);
  const stop = new AbortController();
  const peer = await connectLocalPeer(target, stop.signal);
  await expect(runLocalTask(peer, "do", stop.signal, () => {})).rejects.toThrow(
    "Invalid A2A receipt",
  );
  expect(calls).toEqual(["SendStreamingMessage"]);
});
test("a retired parent cannot submit an earlier preview", async () => {
  const calls = server([completed]);
  const a = scope();
  const { peerId } = await a.register(target);
  const proposal = a.prepare(peerId, "sum");
  a.owner.abort();
  expect(() => proposal.confirm()).toThrow();
  expect(calls).toEqual([]);
});
test.each(["switch", "archive", "project", "closed"])(
  "rechecks the native workspace after preview: %s",
  async (change) => {
    const calls = server([completed]);
    const parent = "0198eb48-8953-7f24-9acc-000000000012";
    let project = { name: "test", path: "fixture" };
    let archived = false;
    let threadId = parent;
    const historyOwner = new AbortController();
    const registry = bindExternalChildren(
      {
        historyOwner,
        selectedProject: () => project,
        readOwnedRoute: () => ({
          threadId,
          catalog: {
            threads: [],
            activeThreadId: threadId,
            overrides: archived ? [{ id: parent, archivedTitle: "gone" }] : [],
          },
        }),
      },
      project.path,
      parent,
      new AbortController().signal,
    );
    const { peerId } = await registry.register(target);
    const proposal = registry.prepare(peerId, "read");
    if (change === "switch") threadId = "0198eb48-8953-7f24-9acc-000000000013";
    if (change === "archive") archived = true;
    if (change === "project") project = { ...project };
    if (change === "closed") historyOwner.abort();
    expect(() => proposal.confirm()).toThrow();
    expect(() => registry.list()).toThrow();
    expect(calls).toEqual([]);
  },
);
test("cancel during a status check waits for the read and dispatches only once", async () => {
  const calls = server([working], true, (method) =>
    task(method === "GetTask" ? "WORKING" : "CANCELED"),
  );
  const a = scope();
  const { peerId } = await a.register(target);
  const { delegationId, done } = a.prepare(peerId, "sum").confirm();
  await done;
  expect(a.list()[0].state).toBe("running");
  await Promise.all([
    a.control(delegationId, "get"),
    a.control(delegationId, "cancel"),
    a.control(delegationId, "cancel"),
  ]);
  expect(calls).toEqual(["SendStreamingMessage", "GetTask", "GetTask", "CancelTask"]);
  expect(a.list()[0].state).toBe("interrupted");
});
test("a lost connection keeps the partial answer without claiming completion", async () => {
  const calls = server([
    {
      statusUpdate: {
        taskId: "remote",
        status: {
          state: "TASK_STATE_WORKING",
          message: { role: "ROLE_AGENT", parts: [{ text: "partial" }] },
        },
      },
    },
  ]);
  const a = scope();
  const { peerId } = await a.register(target);
  await a.prepare(peerId, "sum").confirm().done;
  expect(a.list()).toMatchObject([{ state: "unknown", preview: "partial", canCheck: true }]);
  expect(calls).toEqual(["SendStreamingMessage", "GetTask"]);
});
test("authentication waits for provider verification and cannot become a text continuation", async () => {
  server([
    {
      statusUpdate: {
        taskId: "remote",
        contextId: "context",
        status: { state: "TASK_STATE_AUTH_REQUIRED" },
      },
    },
  ]);
  const a = scope();
  const { peerId } = await a.register(target);
  const { delegationId, done } = a.prepare(peerId, "sum").confirm();
  await done;
  expect(a.list()).toMatchObject([{ state: "waiting-auth", canContinue: false, canCheck: true }]);
  expect(() => a.prepare(peerId, "not a credential", delegationId)).toThrow();
});
test("disposing the local observer does not request remote cancellation", async () => {
  const calls = server([working]);
  const stop = new AbortController();
  const peer = await connectLocalPeer(target, stop.signal);
  await runLocalTask(peer, "do", stop.signal, () => stop.abort("detached"));
  expect(calls).toEqual(["SendStreamingMessage"]);
});
