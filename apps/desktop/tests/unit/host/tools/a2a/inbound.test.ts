import { afterEach, expect, test, vi } from "vite-plus/test";
import { createInboundHandler } from "@host/app/a2a/listenInboundAgent.ts";
import { inboundTasks, type InboundExecutor } from "@host/orchestration/delegation/inboundTasks.ts";
import { connectLocalPeer } from "@host/tools/a2a/localTransport.ts";
import { runLocalTask } from "@host/tools/a2a/localTask.ts";
const origin = "http://127.0.0.1:42517/";
function endpoint(execute: InboundExecutor) {
  const owner = new AbortController();
  const { handle, token, activity, protocolRejections } = createInboundHandler(
    execute,
    owner.signal,
  );
  function send(path: string, init: RequestInit) {
    const headers = new Headers(init.headers);
    headers.set("host", new URL(origin).host);
    return handle(new Request(new URL(path, origin), { ...init, headers }), 42517);
  }
  async function rpc(method: string, params: object) {
    const response = await send("/", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return response.json();
  }
  return { owner, send, rpc, token, activity, protocolRejections };
}
const message = { role: "ROLE_USER", messageId: "unique", parts: [{ text: "hello" }] };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
test("inbound grant is isolated from other listeners, browser origins and invalid requests", async () => {
  const execute = vi.fn<InboundExecutor>();
  const a = endpoint(execute),
    b = endpoint(execute);
  const path = "/.well-known/agent-card.json";
  expect((await a.send(path, {})).status).toBe(401);
  expect((await a.send(path, { headers: { authorization: `Bearer ${b.token}` } })).status).toBe(
    401,
  );
  expect(
    (
      await a.send(path, {
        headers: { authorization: `Bearer ${a.token}`, origin: "https://example.org" },
      })
    ).status,
  ).toBe(403);
  for (const invalid of [
    { taskId: "alien" },
    { contextId: { foreign: true } },
    { parts: [{ url: "file:///private" }] },
    { role: "ROLE_AGENT" },
    { parts: [{ text: "界".repeat(180000) }] },
  ])
    expect(await a.rpc("SendMessage", { message: { ...message, ...invalid } })).toMatchObject({
      error: { code: -32602 },
    });
  expect(a.protocolRejections()).toBe(5);
  expect(b.protocolRejections()).toBe(0);
  expect(execute).not.toHaveBeenCalled();
  a.owner.abort();
  b.owner.abort();
});
test("one execution per ID; changed payloads conflict and concurrent tasks are declined", async () => {
  const gate = Promise.withResolvers<{ state: "completed"; text: string }>();
  const execute = vi.fn<InboundExecutor>(() => gate.promise);
  const { rpc, owner } = endpoint(execute);
  const input = { message, configuration: { returnImmediately: true } };
  const first = await rpc("SendMessage", input);
  const id = first.result.task.id;
  expect(await rpc("SendMessage", input)).toEqual(first);
  expect(
    await rpc("SendMessage", { message: { ...message, parts: [{ text: "different" }] } }),
  ).toMatchObject({ error: { code: -32602 } });
  expect(await rpc("SendMessage", { message: { ...message, messageId: "second" } })).toMatchObject({
    error: { code: -32000 },
  });
  expect(execute).toHaveBeenCalledTimes(1);
  gate.resolve({ state: "completed", text: "answer" });
  await gate.promise;
  expect(await rpc("GetTask", { id })).toMatchObject({
    result: { status: { state: "TASK_STATE_COMPLETED" } },
  });
  expect(await rpc("CancelTask", { id })).toMatchObject({ error: { code: -32002 } });
  owner.abort();
});
test("outbound client consumes the authenticated card, stream and task query", async () => {
  const { send, token, owner } = endpoint(async ({ text }) => ({
    state: "completed",
    text: text.toUpperCase(),
  }));
  vi.stubGlobal("fetch", send);
  const peer = await connectLocalPeer({ address: origin, bearer: token }, owner.signal);
  const long = "审查🔍\n".repeat(18000) + "end";
  const result = await runLocalTask(peer, long, owner.signal, () => {});
  expect(result).toMatchObject({ state: "completed", text: long.toUpperCase() });
  expect(await peer.query("get", result.taskId!, owner.signal)).toMatchObject({
    id: result.taskId,
  });
  owner.abort();
});
test("cancel waits for executor acknowledgement, and detached observers do not interrupt work", async () => {
  const owner = new AbortController();
  const gate = Promise.withResolvers<{ state: "canceled" }>();
  const execute = vi.fn<InboundExecutor>(() => gate.promise);
  const tasks = inboundTasks(execute, owner.signal);
  const task = tasks.submit("m", "hello");
  const subscriber = new AbortController();
  const abandoned = tasks.wait(task.id, subscriber.signal);
  subscriber.abort();
  await expect(abandoned).rejects.toThrow();
  expect(execute.mock.calls[0][0].signal.aborted).toBe(false);
  expect(tasks.cancel(task.id).state).toBe("working");
  expect(tasks.activity()[0].state).toBe("canceling");
  expect(execute.mock.calls[0][0].signal.aborted).toBe(true);
  gate.resolve({ state: "canceled" });
  expect((await tasks.wait(task.id, owner.signal)).state).toBe("canceled");
  owner.abort();
});
test("timeout cannot allow overlapping work or leak a late result", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const gate = Promise.withResolvers<{ state: "completed"; text: string }>();
  const tasks = inboundTasks(() => gate.promise, owner.signal);
  const task = tasks.submit("m", "hello");
  await vi.advanceTimersByTimeAsync(90000);
  expect(tasks.get(task.id).state).toBe("failed");
  expect(() => tasks.submit("m2", "other")).toThrow("busy");
  gate.resolve({ state: "completed", text: "late" });
  await gate.promise;
  expect(tasks.get(task.id).answer).toBeUndefined();
  expect(tasks.activity()[0].state).toBe("timeout");
  owner.abort();
  expect(() => tasks.submit("m3", "third")).toThrow();
});
test("closing an active listener releases the deadline and stops accepting work", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const gate = Promise.withResolvers<{ state: "completed"; text: string }>();
  const execute = vi.fn<InboundExecutor>(() => gate.promise);
  const tasks = inboundTasks(execute, owner.signal);
  const task = tasks.submit("one", "hello");
  const waiting = tasks.wait(task.id, new AbortController().signal);
  owner.abort();
  expect((await waiting).state).toBe("failed");
  expect(execute.mock.calls[0][0].signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(() => tasks.get(task.id)).toThrow();
  gate.resolve({ state: "completed", text: "late" });
  await gate.promise;
});
test("private executor failures are never returned to the caller", async () => {
  const { rpc, owner } = endpoint(async () => {
    throw Error("local-only failure");
  });
  const response = await rpc("SendMessage", { message });
  expect(response.result.task.status.state).toBe("TASK_STATE_FAILED");
  expect(JSON.stringify(response)).not.toContain("local-only");
  owner.abort();
});

test("client context correlates only, never binds a local thread or a previous message", async () => {
  const execute = vi.fn<InboundExecutor>(async () => ({
    state: "completed",
    text: "private answer",
  }));
  const { owner, rpc } = endpoint(execute);
  const call = (contextId: string) => rpc("SendMessage", { message: { ...message, contextId } });
  try {
    const first = await call("ctx-hermes");
    expect(first.result.task.contextId).toBe("ctx-hermes");
    expect(await call("ctx-hermes")).toEqual(first);
    expect(await call("ctx-other")).toMatchObject({ error: { code: -32602 } });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).not.toHaveProperty("contextId");
  } finally {
    owner.abort();
  }
});
test("activity retains short terminal tasks without prompts or answers until listener shutdown", async () => {
  const owner = new AbortController();
  const tasks = inboundTasks(
    async () => ({ state: "completed", text: "private answer" }),
    owner.signal,
  );
  const task = tasks.submit("private id", "private prompt");
  await tasks.wait(task.id, owner.signal);
  expect(tasks.activity()).toEqual([
    {
      id: task.id,
      peerId: "default",
      state: "completed",
      startedAt: expect.any(Number),
      finishedAt: expect.any(Number),
    },
  ]);
  owner.abort();
  expect(tasks.activity()).toEqual([]);
});

test("provider failures remain local even on task re-query", async () => {
  const { owner, activity, rpc } = endpoint(async () => ({
    state: "failed",
    failure: "authorization",
  }));
  try {
    const reply = await rpc("SendMessage", { message });
    expect(activity()[0].failure).toBe("authorization");
    const task = await rpc("GetTask", { id: reply.result.task.id });
    expect(JSON.stringify([reply, task])).not.toContain("authorization");
    expect(task.result.status.state).toBe("TASK_STATE_FAILED");
  } finally {
    owner.abort();
  }
});

test("bearer grants isolate RPC reads, cancellation and retries, including revocation during parsing", async () => {
  const owner = new AbortController();
  const execute = vi.fn<InboundExecutor>(async () => ({ state: "completed", text: "answer" }));
  const server = createInboundHandler(execute, owner.signal);
  const id = server.peers.grant("Local helper");
  const second = server.peers.token(id)!;
  expect(() => server.peers.grant("local helper")).toThrow();
  expect(JSON.stringify(server.peers.list())).not.toContain(second);
  function call(token: string, method: string, params: object) {
    return server.handle(
      new Request(origin, {
        method: "POST",
        headers: {
          host: new URL(origin).host,
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      42517,
    );
  }
  const first = await (await call(server.token, "SendMessage", { message })).json();
  for (const method of ["GetTask", "CancelTask"])
    expect(await (await call(second, method, { id: first.result.task.id })).json()).toMatchObject({
      error: { code: -32001 },
    });
  const other = await (await call(second, "SendMessage", { message })).json();
  expect(other.result.task.id).not.toBe(first.result.task.id);
  const pending = call(second, "SendMessage", { message: { ...message, messageId: "late" } });
  server.revoke(id);
  expect((await pending).status).toBe(401);
  expect((await call(second, "GetTask", { id: other.result.task.id })).status).toBe(401);
  expect(execute).toHaveBeenCalledTimes(2);
  expect((await call(server.token, "GetTask", { id: first.result.task.id })).status).toBe(200);
  owner.abort();
});

test.each(["SendMessage", "SendStreamingMessage"])(
  "a lease expiring during %s cannot return an answer or replay it before cleanup",
  async (method) => {
    const owner = new AbortController();
    let current = true;
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const server = createInboundHandler(
      async () => {
        started.resolve();
        await gate.promise;
        return { state: "completed", text: "private result" };
      },
      owner.signal,
      { current: () => current },
    );
    const send = () =>
      server.handle(
        new Request(origin, {
          method: "POST",
          headers: {
            host: new URL(origin).host,
            authorization: `Bearer ${server.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { message } }),
        }),
        42517,
      );
    const reply = send();
    await started.promise;
    current = false;
    gate.resolve();
    const response = await reply;
    if (method === "SendMessage") expect(response.status).toBe(401);
    else await expect(response.text()).rejects.toThrow("Stream closed");
    expect((await send()).status).toBe(503);
    owner.abort();
  },
);

test("long reviews outlive the short deadline but still honor explicit cancellation", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  const gate = Promise.withResolvers<{ state: "canceled" }>();
  const execute = vi.fn<InboundExecutor>(() => gate.promise);
  const tasks = inboundTasks(execute, owner.signal);
  const task = tasks.submit("review", "审查".repeat(18000));
  await vi.advanceTimersByTimeAsync(90001);
  expect(tasks.get(task.id).state).toBe("working");
  tasks.cancel(task.id);
  expect(execute.mock.calls[0][0].signal.aborted).toBe(true);
  gate.resolve({ state: "canceled" });
  expect((await tasks.wait(task.id, owner.signal)).state).toBe("canceled");
  owner.abort();
});
