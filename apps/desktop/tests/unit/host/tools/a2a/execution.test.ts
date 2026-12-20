import { rm, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { inboundDelegations } from "@host/workspace/resources/inboundDelegations.ts";
import { inboundAgentRequests } from "@host/app/window/rpc/inboundAgentRequests.ts";
import { listenInboundAgent } from "@host/app/a2a/listenInboundAgent.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, rm: vi.fn(fs.rm), rmdir: vi.fn(fs.rmdir) };
});
vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
vi.mock("@host/app/a2a/listenInboundAgent.ts", () => ({ listenInboundAgent: vi.fn() }));

test("only a live local approval for this task can open an engine", async () => {
  const owner = new AbortController();
  const input = { id: "one", text: "sample", signal: owner.signal };
  const approval = Promise.withResolvers<"once">();
  const gate = inboundDelegations(
    () => true,
    async (text) => (text === "sample" ? "session" : approval.promise),
  );
  expect(await gate.execute(input)).toEqual({ state: "rejected" });
  const next = gate.execute({ ...input, id: "two", text: "new" });
  expect(gate.awaiting()).toBe("two");
  owner.abort();
  approval.resolve("once");
  expect(await next).toEqual({ state: "canceled" });
  expect(gate.awaiting()).toBeUndefined();
  expect(openAppServer).not.toHaveBeenCalled();
});

test.each([
  "success",
  "busy directory",
  "attached",
  "tool",
  "network",
  "other turn",
  "other thread",
  "disconnect",
  "quota",
  "abort",
])("isolated engine: %s", async (mode) => {
  const owner = new AbortController();
  const close = vi.fn(async () => {});
  const open = vi.mocked(openAppServer);
  const start = vi.fn();
  const turn = vi.fn();
  open.mockImplementationOnce(async ({ onNotification, onDisconnect }) => ({
    close,
    configuredTextModel: "fixture",
    configuredProviderId: "local",
    textIsolationConfig: { mcp_servers: { demo: { enabled: false } }, plugins: {} },
    async request(method, params) {
      if (method === "thread/start") {
        start(params);
        const route = { model: "fixture", modelProvider: "local" };
        return {
          ...route,
          thread: {
            ...route,
            id: "fresh",
            attachedToThreadId: mode === "attached" ? "main" : null,
            ephemeral: true,
            environments: [],
            turns: [],
          },
          runtimeWorkspaceRoots: [],
          instructionSources: [],
          approvalPolicy: "never",
          approvalsReviewer: "user",
          sandbox: { type: "readOnly", networkAccess: mode === "network" },
        };
      }
      if (method !== "turn/start") throw Error();
      turn(params);
      const threadId = "fresh";
      const turnId = "turn";
      if (mode === "tool")
        onNotification({
          method: "item/started",
          params: { threadId, turnId, item: { type: "commandExecution" } },
        });
      if (mode === "abort") owner.abort();
      if (mode === "disconnect") onDisconnect(Error("private"));
      onNotification({
        method: "item/completed",
        params: {
          threadId: mode === "other thread" ? "wrong" : threadId,
          turnId,
          item: { type: "agentMessage", text: "answer" },
        },
      });
      onNotification({
        method: "turn/completed",
        params: {
          threadId,
          turn:
            mode === "quota"
              ? {
                  id: turnId,
                  status: "failed",
                  error: { message: "secret", codexErrorInfo: "usageLimitExceeded" },
                }
              : { id: turnId, status: "completed" },
        },
      });
      return { turn: { id: mode === "other turn" ? "wrong" : turnId } };
    },
  }));
  const gate = inboundDelegations(
    () => true,
    async () => "once",
  );
  if (mode === "busy directory")
    vi.mocked(rm).mockRejectedValueOnce(Object.assign(Error("locked"), { code: "EBUSY" }));
  const task = gate.execute({ id: "a", text: "prompt", signal: owner.signal });

  expect(await task).toEqual(
    mode === "success" || mode === "busy directory"
      ? { state: "completed", text: "answer" }
      : mode === "abort"
        ? { state: "canceled" }
        : {
            state: "failed",
            failure:
              mode === "disconnect"
                ? "connection"
                : mode === "quota"
                  ? "quota"
                  : mode === "network" || mode === "attached"
                    ? "isolation"
                    : "receipt",
          },
  );
  const opts = open.mock.calls.at(-1)![0];
  expect(opts.purpose).toBe("a2a-inbound");
  expect(start.mock.calls[0][0]).toMatchObject({
    cwd: opts.workspace,
    ephemeral: true,
    dynamicTools: [],
    sandbox: "read-only",
    config: {
      mcp_servers: { demo: { enabled: false } },
      features: { shell_tool: false, multi_agent: false, hooks: false },
      "memories.use_memories": false,
    },
  });
  expect(turn).toHaveBeenCalledTimes(mode === "network" || mode === "attached" ? 0 : 1);
  expect(close).toHaveBeenCalledTimes(1);
  if (mode === "busy directory") {
    await vi.waitFor(
      () => {
        expect(rmdir).toHaveBeenCalledWith(opts.workspace);
        expect(existsSync(opts.workspace)).toBe(false);
      },
      { timeout: 3000 },
    );
    expect(turn).toHaveBeenCalledTimes(1);
  }
  expect(existsSync(opts.workspace)).toBe(false);
});

test("window lease binds a project and a page; an expired page cannot copy or renew its grant", async () => {
  vi.useFakeTimers();
  const owner = new AbortController();
  try {
    let project = { name: "test", path: "test" };
    const copy = vi.fn();
    const listen = vi.mocked(listenInboundAgent);
    listen.mockReturnValue({
      address: "local",
      token: "private",
      close: vi.fn(),
      activity: () => [],
      protocolRejections: () => 0,
      cancel: vi.fn(),
      revoke: vi.fn(),
    });
    const { request } = inboundAgentRequests(
      { getWorkspace: () => project },
      owner.signal,
      () => true,
      copy,
      async () => "deny",
    );
    const session = "page";
    const start = { action: "start" as const, session, workspacePath: "test" };
    expect(await request({ session, action: "status" })).toEqual({});
    expect(listen).not.toHaveBeenCalled();
    expect(() => request({ ...start, workspacePath: "other" })).toThrow();
    expect(await request(start)).not.toHaveProperty("token");
    await request({ session: "other", action: "copy" });
    expect(copy).not.toHaveBeenCalled();
    await request({ session, action: "copy" });
    expect(copy).toHaveBeenCalledExactlyOnceWith(listen.mock.calls[0][2]?.peers?.token("default"));
    project = { ...project };
    vi.advanceTimersByTime(1100);
    expect(listen.mock.calls[0][1].aborted).toBe(true);
    await request(start);
    vi.advanceTimersByTime(10100);
    expect(listen.mock.calls[1][1].aborted).toBe(true);
    expect(await request({ session, action: "status" })).toEqual({});
  } finally {
    owner.abort();
    vi.useRealTimers();
  }
});

test("background listening survives page replacement only in the selected project and never grants approval", async () => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  try {
    const project = { path: "p", name: "p" };
    const listen = vi.mocked(listenInboundAgent);
    const copy = vi.fn();
    const approve = vi.fn(async () => "deny" as const);
    let visible = true;
    listen.mockReturnValue({
      address: "local",
      token: "private",
      close: vi.fn(),
      activity: () => [],
      protocolRejections: () => 0,
      cancel: vi.fn(),
      revoke: vi.fn(),
    });
    const { request } = inboundAgentRequests(
      { getWorkspace: () => ({ ...project }) },
      lifetime.signal,
      () => visible,
      copy,
      approve,
    );
    const session = "first";
    await request({
      session,
      action: "start",
      workspacePath: "p",
      background: true,
      multiTurn: true,
    });
    const [execute, signal, options] = listen.mock.calls.at(-1)!;
    expect(options?.multiTurn).toBe(true);
    const status = await request({ session, action: "grant", name: "Hermes" });
    const id = status.peers!.find((p) => p.name === "Hermes")!.id;
    await request({ session, action: "detach" });
    vi.advanceTimersByTime(12000);
    expect(signal.aborted).toBe(false);
    expect(() =>
      request({ session: "second", action: "attach", workspacePath: "other" }),
    ).toThrow();
    expect(
      await request({ session: "second", action: "attach", workspacePath: "p" }),
    ).toMatchObject({ address: "local", background: true });
    await request({ session, action: "stop" });
    await request({ session, action: "copyPeer", id });
    expect(copy).not.toHaveBeenCalled();
    await request({ session: "second", action: "copyPeer", id });
    expect(copy).toHaveBeenCalledWith(options?.peers?.token(id));
    expect(await execute({ id: "task", text: "hello", peerId: id, signal })).toEqual({
      state: "rejected",
    });
    expect(approve).toHaveBeenCalledWith("hello", signal, "Hermes");
    visible = false;
    vi.advanceTimersByTime(1100);
    expect(signal.aborted).toBe(true);
    expect(options?.peers?.token(id)).toBeUndefined();
  } finally {
    lifetime.abort();
    vi.useRealTimers();
  }
});
