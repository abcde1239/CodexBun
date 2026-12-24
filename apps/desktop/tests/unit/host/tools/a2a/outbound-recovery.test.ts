import { connectLocalPeer } from "@host/tools/a2a/localTransport.ts";
import { runLocalTask } from "@host/tools/a2a/localTask.ts";
import { afterEach, expect, test, vi } from "vite-plus/test";

const address = "http://127.0.0.1:42001/";
const id = "remote-task";
const contextId = "remote-context";
const working = {
  statusUpdate: { taskId: id, contextId, status: { state: "TASK_STATE_WORKING" } },
};
const completed = {
  statusUpdate: { taskId: id, contextId, status: { state: "TASK_STATE_COMPLETED" } },
};
const snapshot = (state: string, taskId = id) => ({
  id: taskId,
  contextId,
  status: { state: `TASK_STATE_${state}` },
});
type Request = { method: string; id: string; params: Record<string, unknown> };
function json(rpc: Request, result: object) {
  return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
}
function event(rpc: Request, result: object) {
  return new TextEncoder().encode(
    `data: ${JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result })}\n\n`,
  );
}
function stream(rpc: Request, results: object[], stall = false) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const result of results) controller.enqueue(event(rpc, result));
        if (!stall) controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}
async function peer(handle: (request: Request) => Response, modern = true) {
  const requests: Request[] = [];
  const stop = new AbortController();
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    if (options.body === undefined)
      return Response.json({
        name: "Fixture",
        capabilities: { streaming: true },
        defaultOutputModes: ["text/plain"],
        ...(modern
          ? {
              supportedInterfaces: [
                { protocolBinding: "JSONRPC", protocolVersion: "1.0", url: address },
              ],
            }
          : { protocolVersion: "0.3.0", url: address }),
      });
    if (typeof options.body !== "string") throw Error("Expected RPC body");
    const request: Request = JSON.parse(options.body);
    requests.push(request);
    return handle(request);
  });
  const connection = await connectLocalPeer({ address, bearer: "fixture" }, stop.signal);
  return {
    stop,
    connection,
    requests,
    methods: () => requests.map(({ method }) => method),
    run: (progress = vi.fn()) => runLocalTask(connection, "test", stop.signal, progress),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("1.0 resumes with a fresh Task snapshot and never resends", async () => {
  const first = {
    artifactUpdate: {
      taskId: id,
      contextId,
      artifact: { artifactId: "a", parts: [{ text: "old" }] },
    },
  };
  const next = {
    artifactUpdate: {
      taskId: id,
      append: true,
      artifact: { artifactId: "a", parts: [{ text: " result" }] },
    },
  };
  const p = await peer((rpc) =>
    rpc.method === "SendStreamingMessage"
      ? stream(rpc, [working, first])
      : stream(rpc, [
          {
            task: {
              ...snapshot("WORKING"),
              artifacts: [{ artifactId: "a", parts: [{ text: "new" }] }],
            },
          },
          next,
          completed,
        ]),
  );
  const progress = vi.fn();
  await expect(p.run(progress)).resolves.toMatchObject({
    state: "completed",
    taskId: id,
    contextId,
    text: "new result",
  });
  expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask"]);
  expect(p.requests[1].params).toEqual({ id });
  expect(progress.mock.calls.map(([row]) => row.text)).toContain("old");
});

test.each(["missing-snapshot", "wrong-task", "wrong-context"])(
  "1.0 rejects a %s recovery receipt without publishing it or falling back",
  async (conflict) => {
    const p = await peer((rpc) =>
      rpc.method === "SendStreamingMessage"
        ? stream(rpc, [working])
        : stream(rpc, [
            conflict === "missing-snapshot"
              ? completed
              : {
                  task: {
                    ...snapshot("COMPLETED", conflict === "wrong-task" ? "foreign" : id),
                    ...(conflict === "wrong-context" && { contextId: "foreign" }),
                  },
                },
          ]),
    );
    const progress = vi.fn();
    await expect(p.run(progress)).rejects.toThrow("Invalid A2A receipt");
    expect(progress).toHaveBeenCalledOnce();
    expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask"]);
  },
);

test.each(["unsupported", "empty", "timed-out"])(
  "1.0 %s recovery falls back to one verified GetTask",
  async (failure) => {
    const entered = Promise.withResolvers<void>();
    if (failure === "timed-out") vi.useFakeTimers();
    const p = await peer((rpc) => {
      if (rpc.method === "SendStreamingMessage") return stream(rpc, [working]);
      if (rpc.method === "GetTask") return json(rpc, snapshot("COMPLETED"));
      if (failure === "timed-out") {
        entered.resolve();
        return stream(rpc, [], true);
      }
      return failure === "empty"
        ? stream(rpc, [])
        : Response.json({
            jsonrpc: "2.0",
            id: rpc.id,
            error: { code: -32601, message: "Not supported" },
          });
    });
    const result = p.run();
    if (failure === "timed-out") {
      await entered.promise;
      await vi.advanceTimersByTimeAsync(4999);
      expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask"]);
      await vi.advanceTimersByTimeAsync(1);
    }
    await expect(result).resolves.toMatchObject({ state: "completed", confirmation: "query" });
    expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask", "GetTask"]);
  },
);

test("1.0 handshake timer is cleared after the validated first Task snapshot", async () => {
  vi.useFakeTimers();
  const firstTask = Promise.withResolvers<void>();
  let complete: (() => void) | undefined;
  const p = await peer((rpc) => {
    if (rpc.method === "SendStreamingMessage") return stream(rpc, [working]);
    if (rpc.method === "GetTask") return json(rpc, snapshot("CANCELED"));
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            event(rpc, {
              task: {
                ...snapshot("WORKING"),
                status: {
                  state: "TASK_STATE_WORKING",
                  message: { role: "ROLE_AGENT", parts: [{ text: "resumed" }] },
                },
              },
            }),
          );
          complete = () => {
            controller.enqueue(event(rpc, completed));
            controller.close();
          };
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  });
  const result = p.run(
    vi.fn((progress) => {
      if (progress.text === "resumed") firstTask.resolve();
    }),
  );
  try {
    await firstTask.promise;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(6000);
    expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask"]);
    complete?.();
    await expect(result).resolves.toMatchObject({ state: "completed", confirmation: "reply" });
    expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask"]);
  } finally {
    p.stop.abort("detached");
    await result;
  }
});

test("fallback rejects a conflicting GetTask context without another recovery", async () => {
  const p = await peer((rpc) => {
    if (rpc.method === "SendStreamingMessage") return stream(rpc, [working]);
    if (rpc.method === "GetTask")
      return json(rpc, { ...snapshot("COMPLETED"), contextId: "foreign" });
    return stream(rpc, []);
  });
  await expect(p.run()).rejects.toThrow("Invalid A2A receipt");
  expect(p.methods()).toEqual(["SendStreamingMessage", "SubscribeToTask", "GetTask"]);
});

test.each([false, true])(
  "legacy verifies missed events via tasks/get (already terminal=%s)",
  async (terminal) => {
    const legacy = (state: string) => ({
      kind: "status-update",
      taskId: id,
      contextId,
      final: state === "completed",
      status: { state },
    });
    let subscribed = false;
    const p = await peer((rpc) => {
      if (rpc.method === "message/stream") return stream(rpc, [legacy("working")]);
      if (rpc.method === "tasks/get")
        return json(rpc, {
          kind: "task",
          id,
          contextId,
          status: { state: terminal || subscribed ? "completed" : "working" },
          ...(subscribed && {
            artifacts: [{ parts: [{ kind: "text", text: "Full task result" }] }],
          }),
        });
      subscribed = true;
      return stream(rpc, [legacy("completed")]);
    }, false);
    await expect(p.run()).resolves.toMatchObject({
      state: "completed",
      confirmation: "query",
      text: terminal ? "" : "Full task result",
    });
    expect(p.methods()).toEqual([
      "message/stream",
      "tasks/get",
      ...(terminal ? [] : ["tasks/resubscribe", "tasks/get"]),
    ]);
    if (!terminal) expect(p.requests[2].params).toEqual({ id });
  },
);

test.each(["matching", "foreign-task", "foreign-context"])(
  "legacy append without a baseline only signals a recheck if identity matches (%s)",
  async (identity) => {
    let subscribed = false;
    const status = (state: string) => ({
      kind: "status-update",
      taskId: id,
      contextId,
      final: state === "completed",
      status: { state, message: { role: "agent", parts: [{ kind: "text", text: state }] } },
    });
    const p = await peer((rpc) => {
      if (rpc.method === "message/stream") return stream(rpc, [status("working")]);
      if (rpc.method === "tasks/get")
        return json(rpc, {
          kind: "task",
          id,
          contextId,
          status: { state: subscribed ? "completed" : "working" },
          ...(subscribed && {
            artifacts: [{ parts: [{ kind: "text", text: "Verified full result" }] }],
          }),
        });
      subscribed = true;
      return stream(
        rpc,
        [
          {
            kind: "artifact-update",
            taskId: identity === "foreign-task" ? "foreign" : id,
            contextId: identity === "foreign-context" ? "foreign" : contextId,
            append: true,
            lastChunk: true,
            artifact: {
              artifactId: "missed",
              parts: [{ kind: "text", text: "Unverified suffix" }],
            },
          },
          status("working"),
          status("completed"),
        ],
        true,
      );
    }, false);
    const progress = vi.fn();
    if (identity === "matching") {
      await expect(p.run(progress)).resolves.toMatchObject({
        state: "completed",
        confirmation: "query",
        text: "Verified full result",
      });
    } else {
      await expect(p.run(progress)).rejects.toThrow("Invalid A2A receipt");
    }
    expect(progress).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "working" }));
    expect(p.methods()).toEqual([
      "message/stream",
      "tasks/get",
      "tasks/resubscribe",
      ...(identity === "matching" ? ["tasks/get"] : []),
    ]);
  },
);

test("legacy status-only recovery cannot claim completion without a confirmed snapshot", async () => {
  const p = await peer((rpc) => {
    if (rpc.method === "tasks/get") return new Response(null, { status: 503 });
    return stream(rpc, [
      {
        kind: "status-update",
        taskId: id,
        contextId,
        final: rpc.method === "tasks/resubscribe",
        status: { state: rpc.method === "message/stream" ? "working" : "completed" },
      },
    ]);
  }, false);
  await expect(p.run()).resolves.toMatchObject({
    state: "unknown",
    confirmation: "unconfirmed",
    taskId: id,
  });
  expect(p.methods()).toEqual(["message/stream", "tasks/get", "tasks/resubscribe", "tasks/get"]);
});

test.each(["user", "detached"])(
  "%s stop during resubscription preserves cancellation semantics",
  async (reason) => {
    const entered = Promise.withResolvers<void>();
    const p = await peer((rpc) => {
      if (rpc.method === "SendStreamingMessage") return stream(rpc, [working]);
      if (rpc.method === "CancelTask") return json(rpc, snapshot("CANCELED"));
      entered.resolve();
      return stream(rpc, [], true);
    });
    const result = p.run();
    await entered.promise;
    p.stop.abort(reason);
    await expect(result).resolves.toMatchObject({
      state: reason === "user" ? "canceled" : "unknown",
      cancelRequested: true,
    });
    expect(p.methods()).toEqual([
      "SendStreamingMessage",
      "SubscribeToTask",
      ...(reason === "user" ? ["CancelTask"] : []),
    ]);
  },
);

test("disconnect before any task id cannot trigger either read or resend", async () => {
  const p = await peer((rpc) => stream(rpc, []));
  await expect(p.run()).resolves.toMatchObject({ state: "unknown", confirmation: "unconfirmed" });
  expect(p.methods()).toEqual(["SendStreamingMessage"]);
});

test.each([true, false])("send mode overrides are honored (modern=%s)", async (modern) => {
  const p = await peer((rpc) => stream(rpc, []), modern);
  const { connection } = p;
  const card = { ...connection.card, acceptedOutputModes: ["text/markdown"] };
  // The registry can refresh its public card without changing the transport closure.
  await runLocalTask({ ...connection, card }, "test", p.stop.signal, vi.fn());
  await runLocalTask(
    { ...connection, card: { ...card, acceptedOutputModes: undefined } },
    "test",
    p.stop.signal,
    vi.fn(),
  );
  expect(p.requests[0].params.configuration).toMatchObject({
    acceptedOutputModes: ["text/markdown"],
  });
  expect(p.requests[1].params.configuration).not.toHaveProperty("acceptedOutputModes");
});

test.each(["empty", "authoritative", "different-state"])(
  "legacy snapshot-backed recovery retains only verified, explicitly partial text (%s)",
  async (mode) => {
    vi.useFakeTimers();
    const baseline = { kind: "task", id, contextId, status: { state: "working" } };
    const subscribed = Promise.withResolvers<void>();
    let connected = false;
    const p = await peer((rpc) => {
      if (rpc.method === "message/stream") return stream(rpc, [baseline]);
      if (rpc.method === "tasks/get")
        return json(
          rpc,
          connected
            ? {
                ...baseline,
                status: { state: mode === "different-state" ? "failed" : "input-required" },
                artifacts:
                  mode === "authoritative" ? [{ parts: [{ kind: "text", text: "saved" }] }] : [],
              }
            : baseline,
        );
      connected = true;
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(event(rpc, baseline));
            setTimeout(() => {
              c.enqueue(
                event(rpc, {
                  kind: "status-update",
                  taskId: id,
                  contextId,
                  status: {
                    state: "working",
                    message: { role: "agent", parts: [{ kind: "text", text: "resumed" }] },
                  },
                }),
              );
              c.enqueue(
                event(rpc, {
                  kind: "status-update",
                  taskId: id,
                  contextId,
                  status: { state: "input-required" },
                  final: true,
                }),
              );
              c.close();
            }, 6000);
            subscribed.resolve();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }, false);
    const result = p.run();
    await subscribed.promise;
    await vi.advanceTimersByTimeAsync(6001);
    const outcome = await result;
    expect(outcome.text).toBe(
      mode === "empty" ? "resumed" : mode === "authoritative" ? "saved" : "",
    );
    expect(!!outcome.partial).toBe(mode === "empty");
    expect(p.methods()).toEqual(["message/stream", "tasks/get", "tasks/resubscribe", "tasks/get"]);
  },
);
