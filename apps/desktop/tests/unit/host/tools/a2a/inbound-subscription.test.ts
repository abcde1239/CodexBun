import { createInboundHandler } from "@host/app/a2a/listenInboundAgent.ts";
import type { InboundExecutor } from "@host/orchestration/delegation/inboundTasks.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";

const origin = "http://127.0.0.1:42517/";
const message = { role: "ROLE_USER", messageId: "unique", parts: [{ text: "hello" }] };
const working = "TASK_STATE_WORKING";
const completed = "TASK_STATE_COMPLETED";
const failed = "TASK_STATE_FAILED";
const canceled = "TASK_STATE_CANCELED";

function fixture() {
  const lifetime = new AbortController();
  const finish = Promise.withResolvers<Awaited<ReturnType<InboundExecutor>>>();
  const execute = vi.fn<InboundExecutor>(() => finish.promise);
  const server = createInboundHandler(execute, lifetime.signal);
  const peerId = server.peers.grant("Authorized caller");
  const bearer = server.peers.token(peerId)!;
  let requestId = 0;
  function send(
    method: string,
    params: object,
    options: { token?: string; signal?: AbortSignal } = {},
  ) {
    return server.handle(
      new Request(origin, {
        method: "POST",
        signal: options.signal,
        headers: {
          host: new URL(origin).host,
          authorization: `Bearer ${options.token ?? bearer}`,
          "content-type": "application/json",
          "a2a-version": "1.0",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
      }),
      42517,
    );
  }
  async function submit() {
    const reply = await send("SendMessage", {
      message,
      configuration: { returnImmediately: true },
    });
    const value = (await reply.json()) as { result: { task: { id: string; contextId: string } } };
    return value.result.task;
  }
  return { server, peerId, lifetime, finish, execute, send, submit };
}

function stream(response: Response) {
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response.body!.getReader();
  async function next() {
    const frame = await reader.read();
    if (frame.done) return;
    const wire = new TextDecoder().decode(frame.value);
    expect(wire.startsWith("data: ")).toBe(true);
    return JSON.parse(wire.slice(6)) as { id: number; result: unknown };
  }
  return { reader, next };
}

afterEach(() => vi.useRealTimers());

test("authenticated reconnection starts with the same task snapshot, streams the terminal updates once, and never resubmits", async () => {
  const f = fixture();
  try {
    const first = stream(await f.send("SendStreamingMessage", { message }));
    const initial = await first.next();
    expect(initial).toMatchObject({ id: 1, result: { task: { status: { state: working } } } });
    const { task } = initial!.result as { task: { id: string; contextId: string } };
    await first.reader.cancel();
    expect(f.execute.mock.calls[0]![0].signal.aborted).toBe(false);
    const subscribed = stream(await f.send("SubscribeToTask", { id: task.id }));
    expect(await subscribed.next()).toEqual({ jsonrpc: "2.0", id: 2, result: { task } });
    f.finish.resolve({ state: "completed", text: "answer" });
    expect(await subscribed.next()).toMatchObject({
      id: 2,
      result: {
        artifactUpdate: {
          taskId: task.id,
          contextId: task.contextId,
          artifact: { parts: [{ text: "answer" }] },
        },
      },
    });
    expect(await subscribed.next()).toMatchObject({
      id: 2,
      result: {
        statusUpdate: {
          taskId: task.id,
          contextId: task.contextId,
          status: { state: completed },
        },
      },
    });
    expect(await subscribed.next()).toBeUndefined();
    expect(await (await f.send("SubscribeToTask", { id: task.id })).json()).toMatchObject({
      error: { code: -32004 },
    });
    expect(await (await f.send("GetTask", { id: task.id })).json()).toMatchObject({
      result: { id: task.id, status: { state: completed } },
    });
    expect(f.execute).toHaveBeenCalledTimes(1);
  } finally {
    f.lifetime.abort();
  }
});

test("subscription validates params and does not reveal whether a foreign task exists or is terminal", async () => {
  const f = fixture();
  try {
    const { id } = await f.submit();
    expect((await f.send("SubscribeToTask", { id }, { token: "bad-token" })).status).toBe(401);
    for (const params of [{ taskId: id }, { id, tenant: "other" }, { id, message }])
      expect(await (await f.send("SubscribeToTask", params)).json()).toMatchObject({
        error: { code: -32602 },
      });
    const foreign = () => f.send("SubscribeToTask", { id }, { token: f.server.token });
    expect(await (await foreign()).json()).toMatchObject({ error: { code: -32001 } });
    f.finish.resolve({ state: "failed", failure: "authorization" });
    await f.finish.promise;
    expect(await (await foreign()).json()).toMatchObject({ error: { code: -32001 } });
    expect(f.execute).toHaveBeenCalledTimes(1);
  } finally {
    f.lifetime.abort();
  }
});

test("observer capacity is bounded and canceling a reader releases only that slot", async () => {
  const f = fixture();
  try {
    const { id } = await f.submit();
    const subscriptions = [];
    for (let i = 0; i < 8; i++) subscriptions.push(stream(await f.send("SubscribeToTask", { id })));
    expect(await (await f.send("SubscribeToTask", { id })).json()).toMatchObject({
      error: { code: -32000 },
    });
    await subscriptions[0]!.reader.cancel();
    const replacement = stream(await f.send("SubscribeToTask", { id }));
    expect(await replacement.next()).toMatchObject({
      result: { task: { id, status: { state: working } } },
    });
    expect(f.execute.mock.calls[0]![0].signal.aborted).toBe(false);
  } finally {
    f.lifetime.abort();
  }
});

test("disconnect recovery does not reset the original deadline", async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const { id } = await f.submit();
    const original = stream(await f.send("SubscribeToTask", { id }));
    await original.reader.cancel();
    await vi.advanceTimersByTimeAsync(89999);
    const replacement = stream(await f.send("SubscribeToTask", { id }));
    await replacement.next();
    await vi.advanceTimersByTimeAsync(1);
    expect(await replacement.next()).toMatchObject({
      result: { statusUpdate: { status: { state: failed } } },
    });
    expect(await replacement.next()).toBeUndefined();
    expect(f.execute.mock.calls[0]![0].signal.reason).toBe("deadline-exceeded");
    expect(f.execute).toHaveBeenCalledTimes(1);
  } finally {
    f.lifetime.abort();
  }
});

test("CancelTask waits for acknowledgement and publishes cancellation instead of a late answer", async () => {
  const f = fixture();
  try {
    const { id } = await f.submit();
    const subscribed = stream(await f.send("SubscribeToTask", { id }));
    await subscribed.next();
    expect(await (await f.send("CancelTask", { id })).json()).toMatchObject({
      result: { status: { state: working } },
    });
    expect(f.execute.mock.calls[0]![0].signal.reason).toBe("cancel-requested");
    f.finish.resolve({ state: "completed", text: "must stay private" });
    expect(await subscribed.next()).toMatchObject({
      result: { statusUpdate: { status: { state: canceled } } },
    });
    expect(await subscribed.next()).toBeUndefined();
  } finally {
    f.lifetime.abort();
  }
});

test.each(["revoke", "shutdown", "transport"] as const)(
  "%s closes the subscription without publishing a terminal answer",
  async (action) => {
    const f = fixture();
    try {
      const request = new AbortController();
      const { id } = await f.submit();
      const subscribed = stream(
        await f.send("SubscribeToTask", { id }, { signal: request.signal }),
      );
      await subscribed.next();
      const waiting = subscribed.next();
      if (action === "revoke") f.server.revoke(f.peerId);
      else if (action === "shutdown") f.lifetime.abort();
      else request.abort();
      await expect(waiting).rejects.toThrow("Stream closed");
      const executor = f.execute.mock.calls[0]![0].signal;
      expect(executor.reason).toBe(
        action === "revoke"
          ? "grant-revoked"
          : action === "shutdown"
            ? "listener-closed"
            : undefined,
      );
      if (action === "transport") {
        const resumed = stream(await f.send("SubscribeToTask", { id }));
        expect(await resumed.next()).toMatchObject({ result: { task: { id } } });
        f.finish.resolve({ state: "rejected" });
        expect(await resumed.next()).toMatchObject({
          result: { statusUpdate: { status: { state: "TASK_STATE_REJECTED" } } },
        });
      } else {
        f.finish.resolve({ state: "completed", text: "must stay private" });
        expect((await f.send("GetTask", { id })).status).toBe(action === "revoke" ? 401 : 503);
      }
      expect(f.execute).toHaveBeenCalledTimes(1);
    } finally {
      f.lifetime.abort();
    }
  },
);

test.each(["SendMessage", "SendStreamingMessage"])(
  "%s validates acceptedOutputModes before scheduling",
  async (method) => {
    for (const [modes, code] of [
      [null, -32602],
      ["text/plain", -32602],
      [["text/plain", 42], -32602],
      [["image/png", "application/json"], -32005],
    ]) {
      const f = fixture();
      try {
        const response = await f.send(method, {
          message,
          configuration: { returnImmediately: true, acceptedOutputModes: modes },
        });
        expect(await response.json()).toMatchObject({ error: { code } });
        expect(f.execute).not.toHaveBeenCalled();
        expect(f.server.activity()).toEqual([]);
      } finally {
        f.lifetime.abort();
      }
    }
  },
);

test.each([
  { modes: undefined },
  { modes: [] },
  { modes: ["TEXT/PLAIN"] },
  { modes: ["TeXt/*"] },
  { modes: ["image/png", "*/*"] },
])("accepts text-compatible or unspecified modes: $modes", async ({ modes }) => {
  const f = fixture();
  try {
    const response = await f.send("SendMessage", {
      message,
      configuration: { returnImmediately: true, acceptedOutputModes: modes },
    });
    expect(await response.json()).toMatchObject({
      result: { task: { status: { state: working } } },
    });
    expect(f.execute).toHaveBeenCalledTimes(1);
  } finally {
    f.lifetime.abort();
  }
});
