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
function server(
  events: object[] | ((message: Record<string, unknown>) => object[]),
  modern = true,
  query?: (method: string) => object,
) {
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
    const frames = typeof events === "function" ? events(params.message) : events;
    const bytes = new TextEncoder().encode(
      ": heartbeat\r\n\r\n" +
        frames.map((e) => `data: ${JSON.stringify(envelope(e))}\r\n\r\n`).join(""),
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
test.each([true, false])(
  "task-only input and contextual follow-up use different wire fields (modern=%s)",
  async (modern) => {
    const messages: Record<string, unknown>[] = [];
    const status = (remoteId: string, done: boolean, contextId?: string) =>
      modern
        ? {
            statusUpdate: {
              taskId: remoteId,
              contextId,
              status: { state: done ? "TASK_STATE_COMPLETED" : "TASK_STATE_INPUT_REQUIRED" },
            },
          }
        : {
            kind: "status-update",
            taskId: remoteId,
            contextId,
            final: true,
            status: { state: done ? "completed" : "input-required" },
          };
    const calls = server((message) => {
      messages.push(message);
      if (messages.length === 1) return [status("remote", false)];
      return [status(messages.length === 2 ? "remote" : "next", true, "ctx")];
    }, modern);
    const a = scope();
    const { peerId } = await a.register(target);
    const first = a.prepare(peerId, "Start").confirm();
    await first.done;
    expect(a.list()).toMatchObject([{ state: "waiting-input", canContinue: true }]);
    const operation = a.operation(first.delegationId);
    const answer = a.prepare(peerId, "Answer", first.delegationId).confirm();
    expect(a.operation(first.delegationId)).not.toBe(operation);
    expect(answer.delegationId).toBe(first.delegationId);
    await answer.done;
    expect(messages[1]).toMatchObject({ taskId: "remote" });
    expect(messages[1]).not.toHaveProperty("contextId");
    expect(messages[1]).not.toHaveProperty("referenceTaskIds");
    const followUp = a.prepare(peerId, "Follow up", first.delegationId).confirm();
    expect(followUp.delegationId).not.toBe(first.delegationId);
    await followUp.done;
    expect(messages[2]).toMatchObject({ contextId: "ctx", referenceTaskIds: ["remote"] });
    expect(messages[2]).not.toHaveProperty("taskId");
    expect(a.list()[1]).toMatchObject({ state: "completed", previousId: first.delegationId });
    expect(calls).toEqual(Array(3).fill(modern ? "SendStreamingMessage" : "message/stream"));
  },
);

test("completed work needs a context; context-only answers need no task reference", async () => {
  server([completed]);
  const a = scope();
  let { peerId } = await a.register(target);
  const first = a.prepare(peerId, "Start").confirm();
  await first.done;
  expect(a.list()[0].canContinue).toBe(false);
  expect(() => a.prepare(peerId, "Follow up", first.delegationId)).toThrow();

  const messages: Record<string, unknown>[] = [];
  server((message) => {
    messages.push(message);
    return [{ message: { role: "ROLE_AGENT", parts: [{ text: "answer" }], contextId: "ctx" } }];
  });
  ({ peerId } = await a.register(target));
  const direct = a.prepare(peerId, "Start").confirm();
  await direct.done;
  expect(a.list()[1]).toMatchObject({ canContinue: true, canCheck: false });
  await a.prepare(peerId, "Follow up", direct.delegationId).confirm().done;
  expect(messages[1]).toMatchObject({ contextId: "ctx" });
  expect(messages[1]).not.toHaveProperty("taskId");
  expect(messages[1]).not.toHaveProperty("referenceTaskIds");
});

test.each(["foreign-task", "foreign-context", "referenced-task"])(
  "continuation quarantines a conflicting %s receipt without replay or query",
  async (conflict) => {
    let sends = 0;
    const followUp = conflict === "referenced-task";
    const calls = server(() => {
      if (++sends === 1)
        return [
          followUp
            ? { statusUpdate: { ...completed.statusUpdate, contextId: "ctx" } }
            : {
                statusUpdate: {
                  taskId: "remote",
                  contextId: conflict === "foreign-context" ? "ctx" : undefined,
                  status: { state: "TASK_STATE_INPUT_REQUIRED" },
                },
              },
        ];
      return [
        {
          statusUpdate: {
            ...working.statusUpdate,
            taskId: conflict === "foreign-task" ? "foreign" : "remote",
            contextId: conflict === "foreign-context" ? "foreign" : "ctx",
          },
        },
      ];
    });
    const a = scope();
    const remember = vi.fn();
    a.observe(remember);
    const { peerId } = await a.register(target);
    const first = a.prepare(peerId, "Start").confirm();
    await first.done;
    remember.mockClear();
    const next = a.prepare(peerId, "Follow up", first.delegationId).confirm();
    await next.done;
    expect(a.list().find((entry) => entry.delegationId === next.delegationId)).toMatchObject({
      state: "unknown",
      unverified: true,
      canContinue: false,
      canCheck: !followUp,
    });
    expect(remember).not.toHaveBeenCalled();
    expect(calls).toEqual(["SendStreamingMessage", "SendStreamingMessage"]);
  },
);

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
  expect(calls).toEqual(["SendStreamingMessage", "SubscribeToTask", "GetTask"]);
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
  const a = scope();
  const { peerId } = await a.register(target);
  const { delegationId, done } = a.prepare(peerId, "check").confirm();
  await done;
  expect(a.list()[0]).toMatchObject({ unverified: true, canContinue: false });
  await expect(a.control(delegationId, "cancel")).rejects.toThrow();
  expect(calls).not.toContain("CancelTask");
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
  expect(calls).toEqual([
    "SendStreamingMessage",
    "SubscribeToTask",
    "GetTask",
    "GetTask",
    "CancelTask",
  ]);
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
  expect(calls).toEqual(["SendStreamingMessage", "SubscribeToTask", "GetTask"]);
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
test("a lost cancel receipt is reconciled by reads without repeating the cancellation", async () => {
  const calls = server([working]);
  const a = scope();
  const { peerId } = await a.register(target);
  const { delegationId, done } = a.prepare(peerId, "review").confirm();
  await done;
  await a.control(delegationId, "cancel");
  await a.control(delegationId, "get");
  await a.control(delegationId, "cancel");
  expect(calls.filter((method) => method === "CancelTask")).toHaveLength(1);
  expect(a.list()).toMatchObject([{ state: "unknown", cancelRequested: true }]);
});
test.each(["lost", "conflicting"])(
  "a nonterminal status read does not rearm a %s cancel receipt",
  async (receipt) => {
    const calls = server([working], true, (method) => {
      if (method === "CancelTask") {
        if (receipt === "lost") throw Error("receipt lost");
        return { ...task("CANCELED"), id: "other-task" };
      }
      return task("WORKING");
    });
    const a = scope();
    const { peerId } = await a.register(target);
    const { delegationId, done } = a.prepare(peerId, "review").confirm();
    await done;
    expect(await a.control(delegationId, "cancel")).toBe("cancel-requested");
    await a.control(delegationId, "get");
    const dispatch = vi.fn();
    expect(await a.control(delegationId, "cancel", dispatch)).toBe("not-sent");
    expect(dispatch).not.toHaveBeenCalled();
    expect(calls.filter((method) => method === "CancelTask")).toHaveLength(1);
    expect(a.list()).toMatchObject([{ state: "running", cancelRequested: true }]);
  },
);

test("a recovered context is remembered once after a matching task query", async () => {
  server([], true, () => ({ ...task("WORKING"), contextId: "ctx" }));
  const a = scope();
  const { peerId } = await a.register(target);
  const handle = { delegationId: "local", peerId, taskId: "remote" };
  const remember = vi.fn();
  a.observe(remember);
  a.restore(handle);
  await a.control("local", "get");
  await a.control("local", "get");
  expect(remember).toHaveBeenCalledExactlyOnceWith({ ...handle, contextId: "ctx" });
});

test("a stalled stream cannot hold cancellation open or publish a late completion", async () => {
  const calls = server([], true, () => task("CANCELED"));
  const peer = await connectLocalPeer(target, new AbortController().signal);
  const stop = new AbortController();
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const rpcId = crypto.randomUUID();
  const frame = (result: object) =>
    new TextEncoder().encode(`data: ${JSON.stringify({ jsonrpc: "2.0", id: rpcId, result })}\n\n`);
  const send = vi.fn(async () => ({
    id: rpcId,
    response: new Response(stream.readable, { headers: { "Content-Type": "text/event-stream" } }),
  }));
  const seen = vi.fn();
  const result = runLocalTask({ ...peer, send }, "review", stop.signal, seen);
  await writer.write(frame(working));
  await vi.waitFor(() => expect(seen).toHaveBeenCalledOnce());
  stop.abort();
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 300));
    expect(await Promise.race([result, timeout])).toMatchObject({ state: "canceled" });
    expect(calls).toEqual(["CancelTask"]);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    await writer.abort().catch(() => {});
  }
});

test("failed or conflicting recovery cannot authorize a continuation or cancellation", async () => {
  let context: string | undefined;
  let remoteId = "remote";
  let online = false;
  const calls = server([], true, () => {
    if (!online) throw Error("offline");
    return { ...task("INPUT_REQUIRED"), id: remoteId, contextId: context };
  });
  const a = scope();
  const { peerId } = await a.register(target);
  a.restore({ delegationId: "local", peerId, taskId: "remote", contextId: "expected" });
  const blocked = async () => {
    expect(a.list()[0]).toMatchObject({
      state: "unknown",
      unverified: true,
      canContinue: false,
      canCheck: true,
    });
    expect(() => a.prepare(peerId, "continue", "local")).toThrow();
    const dispatch = vi.fn();
    await expect(a.control("local", "cancel", dispatch)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  };
  await a.control("local", "get");
  await blocked();
  online = true;
  await a.control("local", "get");
  await blocked();
  context = "expected";
  await a.control("local", "get");
  expect(a.list()[0].canContinue).toBe(true);
  const prepared = a.prepare(peerId, "answer", "local");
  context = "different";
  await a.control("local", "get");
  await blocked();
  context = "expected";
  await a.control("local", "get");
  expect(a.list()[0].canContinue).toBe(true);
  expect(() => prepared.confirm()).toThrow();
  const missingContext = a.prepare(peerId, "existing offer", "local");
  context = undefined;
  await a.control("local", "get");
  await blocked();
  expect(() => missingContext.confirm()).toThrow();
  context = "expected";
  await a.control("local", "get");
  expect(a.list()[0].canContinue).toBe(true);
  const prior = a.prepare(peerId, "existing offer", "local");
  remoteId = "different-task";
  await a.control("local", "get");
  await blocked();
  remoteId = "remote";
  await a.control("local", "get");
  expect(a.list()[0].canContinue).toBe(true);
  expect(() => prior.confirm()).toThrow();
  expect(calls).toEqual(Array(9).fill("GetTask"));
});

test("stopping before the first task receipt cannot claim a remote cancel", async () => {
  const calls = server([working]);
  const a = scope();
  const { peerId } = await a.register(target);
  const { delegationId, done } = a.prepare(peerId, "delegate").confirm();
  expect(await a.control(delegationId, "cancel")).toBe("local-stop");
  await done;
  expect(a.list()[0].state).toBe("unknown");
  expect(calls).toEqual(["SendStreamingMessage"]);
});

test("concurrent remote IDs are scoped by peer and cannot alias another local task on that peer", async () => {
  server((m) => [
    working,
    { artifactUpdate: { taskId: "remote", artifact: { artifactId: "shared", parts: m.parts } } },
    completed,
  ]);
  const a = scope();
  const [one, two] = await Promise.all([
    a.register(target),
    a.register({ ...target, bearer: "other" }),
  ]);
  const jobs = [
    a.prepare(one.peerId, "first"),
    a.prepare(two.peerId, "second"),
    a.prepare(one.peerId, "conflicting"),
  ].map((p) => p.confirm());
  await Promise.all(jobs.map((j) => j.done));
  expect(a.list()).toMatchObject([
    { state: "completed", result: { text: "first" } },
    { state: "completed", result: { text: "second" } },
    { state: "unknown" },
  ]);
  expect(a.list()[2]).not.toHaveProperty("result");
  expect(() => a.restore({ delegationId: "older", peerId: one.peerId, taskId: "remote" })).toThrow(
    "Invalid recovery",
  );
  await expect(a.control(jobs[2]!.delegationId, "cancel")).rejects.toThrow();
  a.owner.abort();
});

test("empty rechecks preserve a waiting question; concurrent reads publish each outcome only once", async () => {
  const a = scope(),
    announce = vi.fn();
  a.observe(() => {}, announce);
  let current = "INPUT_REQUIRED";
  server([working], true, () => ({
    ...task(current),
    contextId: "ctx",
    ...(current === "INPUT_REQUIRED" &&
      first && { artifacts: [{ parts: [{ text: "Which branch?" }] }] }),
  }));
  let first = true;
  const { peerId } = await a.register(target);
  const job = a.prepare(peerId, "review").confirm();
  await job.done;
  first = false;
  await a.control(job.delegationId, "get");
  expect(a.list()[0].result?.text).toBe("Which branch?");
  current = "COMPLETED";
  await Promise.all([a.control(job.delegationId, "get"), a.control(job.delegationId, "get")]);
  expect(a.list()[0].result).toBeUndefined();
  expect(announce.mock.calls).toEqual([["waiting-input"], ["completed"]]);
  a.owner.abort();
});
test("same-task history bounds display excerpts without shortening sent messages", async () => {
  const sent: Record<string, unknown>[] = [];
  const answer = "a".repeat(2047) + "🙂";
  server((message) => {
    sent.push(message);
    return [
      {
        kind: "status-update",
        taskId: "remote",
        final: true,
        status: {
          state: "input-required",
          message: { role: "agent", parts: [{ kind: "text", text: answer }] },
        },
      },
    ];
  }, false);
  const a = scope();
  const { peerId } = await a.register(target);
  let id: string | undefined;
  const prefix = "x".repeat(237);
  for (let i = 0; i < 6; i++) {
    const text = `${i}${prefix}🙂end`;
    const handle = a.prepare(peerId, text, id).confirm();
    id = handle.delegationId;
    await handle.done;
    expect(sent[i]).toMatchObject({ parts: [{ text }] });
  }
  expect(a.list()[0].earlier).toBeUndefined();
  expect(a.list(id)[0].earlier).toEqual(
    [1, 2, 3, 4].map((i) => ({ task: `${i}${prefix}…`, answer: "a".repeat(2047), partial: true })),
  );
});
