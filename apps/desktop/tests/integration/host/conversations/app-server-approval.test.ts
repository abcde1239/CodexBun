import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import {
  openAppServer,
  type FileApprovalReply,
  type Packet,
} from "@host/codex/client/appServer.ts";
import { requestReceipt } from "@host/codex/client/requestReceipt.ts";
import { openConversation } from "@host/codex/client/conversation.ts";
import { conversationInstructions } from "@host/workspace/turns/conversationInstructions.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
import {
  unavailableDesktopTool,
  type DesktopToolResult,
} from "@host/codex/turns/desktopToolProtocol.ts";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({
  spawn,
  execFile: (
    _binary: string,
    _args: string[],
    _options: object,
    done: (err: null, result: { stdout: string }) => void,
  ) => done(null, { stdout: "codex-cli 0.172.0" }),
}));

test("a config write uses a scoped engine environment and rejects a correlated packet error", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  spawn.mockReturnValueOnce(child);
  stdin.once("end", () => child.emit("close"));
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const requested = Promise.withResolvers<number>();
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (packet.method === "initialize") send({ id: packet.id, result: {} });
    if (packet.method === "config/value/write") requested.resolve(packet.id);
  });
  vi.stubEnv("CODEXBUN_PUSH_ACCESS_TOKEN", "synthetic-push");
  vi.stubEnv("UNRELATED_SERVICE_KEY", "synthetic-secret");
  vi.stubEnv("WORK_PROVIDER_KEY", "synthetic-provider");
  vi.stubEnv("CODEXBUN_ENGINE_ENV_ALLOWLIST", "WORK_PROVIDER_KEY,CODEXBUN_PUSH_ACCESS_TOKEN");
  const server = await openAppServer({
    binary: resolve("codex.exe"),
    workspace: resolve("project"),
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
  }).finally(vi.unstubAllEnvs);
  try {
    const env = spawn.mock.lastCall?.[2]?.env;
    expect(env.WORK_PROVIDER_KEY).toBe("synthetic-provider");
    expect(env.CODEXBUN_PUSH_ACCESS_TOKEN).toBeUndefined();
    expect(env.UNRELATED_SERVICE_KEY).toBeUndefined();
    const result = server.request("config/value/write", { keyPath: "plugins.fixture.enabled" });
    let completed = false;
    void result.then(
      () => {
        completed = true;
      },
      () => {
        completed = true;
      },
    );
    const id = await requested.promise;
    send({ id: id + 1, result: { status: "ok" } });
    send({ id: String(id), result: { status: "ok" } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(completed).toBe(false);
    send({ id, error: { message: "write failed" }, result: { status: "ok" } });
    await expect(result).rejects.toThrow("write failed");
  } finally {
    await server.close();
  }
});

test("a timed-out receipt detaches on a live connection and a late error cannot affect its next request", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  spawn.mockReturnValueOnce(child);
  stdin.once("end", () => child.emit("close"));
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const expiredId = Promise.withResolvers<number>();
  const nextId = Promise.withResolvers<number>();
  createInterface({ input: stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method === "initialize") send({ id, result: {} });
    if (method === "thread/read") (params.threadId === "expired" ? expiredId : nextId).resolve(id);
  });
  const disconnected = vi.fn();
  const server = await openAppServer({
    binary: resolve("codex.exe"),
    workspace: resolve("project"),
    onNotification: vi.fn(),
    onDisconnect: disconnected,
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const reason = new Error("Deadline elapsed");
    let assertAbandoned!: () => void;
    const expired = requestReceipt(
      (method, params, signal) => {
        const remove = vi.spyOn(signal!, "removeEventListener");
        const add = vi.spyOn(signal!, "addEventListener");
        const receipt = server.request(method, params, signal);
        const abandon = add.mock.calls[0]?.[1];
        assertAbandoned = () => expect(remove).toHaveBeenCalledWith("abort", abandon);
        return receipt;
      },
      "thread/read",
      { threadId: "expired" },
      5_000,
      { failure: () => reason },
    );
    const rejection = expect(expired).rejects.toBe(reason);
    const oldId = await expiredId.promise;
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
    assertAbandoned();

    const next = server.request("thread/read", { threadId: "next" });
    const id = await nextId.promise;
    send({ id: oldId, error: { message: "Late reply" } });
    send({ id, result: { thread: { id: "next" } } });
    await expect(next).resolves.toEqual({ thread: { id: "next" } });
    expect(disconnected).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    await server.close();
  }
});

test.each([
  { name: "new project chat", override: true },
  { name: "resumed project chat", resume: true, override: true },
  { name: "new local chat", local: true, override: true },
  { name: "resumed local chat", local: true, resume: true, override: true },
  { name: "user disabled", resume: true, choice: false },
  { name: "user enabled", choice: true },
  { name: "managed disable", managed: false },
  { name: "tool explicitly disabled", toolEnabled: false },
  { name: "tool disabled in a layer omitted from effective tools", layeredToolEnabled: false },
  {
    name: "tool enabled in a layer omitted from effective tools",
    layeredToolEnabled: true,
    override: true,
  },
  { name: "no consumer with user enabled", noConsumer: true, choice: true },
  { name: "unreadable configuration", unreadableConfig: true },
])(
  "scopes ordinary question defaults: $name",
  async ({
    resume,
    local,
    noConsumer,
    override,
    unreadableConfig,
    choice,
    managed,
    toolEnabled,
    layeredToolEnabled,
  }) => {
    const feature = "default_mode_request_user_input";
    const userInstructions = "Existing user guidance.\n\n  Keep indentation and spacing. ";
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout });
    spawn.mockReturnValueOnce(child);
    stdin.once("end", () => child.emit("close"));
    const workspace = resolve(".");
    const requests = vi.fn();
    createInterface({ input: stdin }).on("line", (line) => {
      const { id, method, params } = JSON.parse(line);
      requests(method, params);
      if (id === undefined) return;
      let result: Packet["result"] = {};
      if (method === "config/read" && !unreadableConfig) {
        result = {
          config: {
            developer_instructions: userInstructions,
            features: choice === undefined ? {} : { [feature]: choice },
            ...(toolEnabled !== undefined && {
              tools: { experimental_request_user_input: { enabled: toolEnabled } },
            }),
          },
          ...(layeredToolEnabled !== undefined && {
            origins: { "tools.experimental_request_user_input.enabled": {} },
            ...(params.includeLayers && {
              layers: [
                {
                  disabledReason: "untrusted project",
                  config: {
                    tools: { experimental_request_user_input: { enabled: !layeredToolEnabled } },
                  },
                },
                {
                  config: {
                    tools: { experimental_request_user_input: { enabled: layeredToolEnabled } },
                  },
                },
                {
                  config: {
                    tools: { experimental_request_user_input: { enabled: !layeredToolEnabled } },
                  },
                },
              ],
            }),
          }),
        };
      } else if (method === "configRequirements/read") {
        result = {
          requirements:
            managed === undefined ? null : { featureRequirements: { [feature]: managed } },
        };
      } else if (method === "thread/start" || method === "thread/resume") {
        const receipt = readOnlyReceipt("thread", process.cwd());
        result = { ...receipt, thread: { ...receipt.thread, ephemeral: false, turns: [] } };
      }
      stdout.write(JSON.stringify({ id, result }) + "\n");
    });
    const turnOwner = vi.fn(() => false);
    const conversation = await openConversation({
      workspace,
      onEvent: vi.fn(),
      instructions: conversationInstructions,
      ...(!noConsumer && { enableDefaultQuestions: turnOwner }),
      ...(local && { localChat: true }),
      ...(resume && { resumeThreadId: "thread" }),
    });
    try {
      const method = resume ? "thread/resume" : "thread/start";
      expect(requests).toHaveBeenCalledWith("config/read", {
        cwd: workspace,
        includeLayers: false,
      });
      expect(requests).not.toHaveBeenCalledWith(
        expect.stringMatching(/^config\/.*write$/),
        expect.anything(),
      );
      expect(spawn.mock.lastCall?.[1]).not.toContainEqual(expect.stringContaining(feature));
      expect(turnOwner).not.toHaveBeenCalled();
      const threadParams = requests.mock.calls.find(([rpc]) => rpc === method)?.[1];
      expect(threadParams.config?.[`features.${feature}`]).toBe(override);
      if (unreadableConfig) expect(threadParams).not.toHaveProperty("developerInstructions");
      else {
        expect(threadParams.developerInstructions).toBe(
          `${userInstructions}\n\n${conversationInstructions.protectedWrites}`,
        );
        expect(threadParams.developerInstructions).toContain("Never edit the theme files directly");
        expect(threadParams.developerInstructions).not.toMatch(
          /request_user_input|ordinary commands/,
        );
      }
    } finally {
      await conversation.close();
    }
  },
);

test("handles dynamic tool replies on the original JSON-RPC ID and cancels resolved requests", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  spawn.mockReturnValueOnce(child);
  stdin.once("end", () => child.emit("close"));
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const written: unknown[] = [];
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (packet.method === "initialize") send({ id: packet.id, result: {} });
    else if (!packet.method) written.push(packet);
  });
  const first = Promise.withResolvers<DesktopToolResult>();
  const cancelled = Promise.withResolvers<DesktopToolResult>();
  const invoke = vi.fn<NonNullable<Parameters<typeof openAppServer>[0]["onDesktopToolCall"]>>();
  invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(cancelled.promise);
  const server = await openAppServer({
    binary: resolve("codex.exe"),
    workspace: resolve("project"),
    onDesktopToolCall: invoke,
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
  });
  try {
    const request = { method: "item/tool/call", params: { threadId: "thread" } };
    send({ ...request, id: 7 });
    send({ ...request, id: 7 });
    send({ ...request, id: "7" });
    expect(invoke).toHaveBeenCalledTimes(2);
    send({ method: "serverRequest/resolved", params: { threadId: "other", requestId: "7" } });
    expect(invoke.mock.calls[1]?.[1].aborted).toBe(false);
    send({ method: "serverRequest/resolved", params: { threadId: "thread", requestId: "7" } });
    expect(invoke.mock.calls[1]?.[1].aborted).toBe(true);
    first.resolve(unavailableDesktopTool);
    cancelled.resolve(unavailableDesktopTool);
    await vi.waitFor(() =>
      expect(written).toStrictEqual([{ id: 7, result: unavailableDesktopTool }]),
    );
    send({ ...request, id: 7 });
    expect(invoke).toHaveBeenCalledTimes(2);

    const stillPending = Promise.withResolvers<DesktopToolResult>();
    invoke.mockReturnValueOnce(stillPending.promise).mockResolvedValue(unavailableDesktopTool);
    send({ ...request, id: "long-running" });
    for (let id = 100; id < 4200; id += 8) {
      for (let next = id; next < Math.min(id + 8, 4200); next++) send({ ...request, id: next });
      await Promise.resolve();
    }
    send({ ...request, id: "long-running" });
    send({ ...request, id: 4199 });
    expect(invoke).toHaveBeenCalledTimes(4103);
    expect(invoke.mock.calls[2]?.[1].aborted).toBe(false);
    expect(written.at(-1)).toEqual({ id: 4199, result: unavailableDesktopTool });
    stillPending.resolve(unavailableDesktopTool);
    await Promise.resolve();
    expect(written.at(-1)).toEqual({ id: "long-running", result: unavailableDesktopTool });
  } finally {
    await server.close();
  }
});

test("stdio replies once to the original server ID without conflating numeric and string IDs", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  spawn.mockReturnValueOnce(child);
  stdin.once("end", () => child.emit("close"));
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const written: unknown[] = [];
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (packet.method === "initialize") send({ id: packet.id, result: {} });
    else if (!packet.method) written.push(packet);
  });
  const approval = vi.fn<(_packet: Packet, reply: FileApprovalReply) => void>();
  const server = await openAppServer({
    binary: resolve("codex.exe"),
    workspace: resolve("project"),
    onFileApproval: approval,
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
  });
  try {
    for (const id of [7, "7", "old"])
      send({ method: "item/fileChange/requestApproval", id, params: {} });
    send({ method: "item/commandExecution/requestApproval", id: "command", params: {} });
    send({
      method: "item/permissions/requestApproval",
      id: "network",
      params: { permissions: { network: { enabled: true } } },
    });
    expect(approval.mock.calls.map(([packet]) => packet.id)).toEqual([7, "7", "old"]);
    const [[, first], [, second]] = approval.mock.calls;
    second("decline");
    first("accept");
    second("accept");
    first("decline");
    expect(written).toStrictEqual([
      { id: "command", result: { decision: "decline" } },
      { id: "network", result: { permissions: {}, scope: "turn" } },
      { id: "7", result: { decision: "decline" } },
      { id: 7, result: { decision: "accept" } },
    ]);
  } finally {
    await server.close();
  }
  const write = vi.spyOn(stdin, "write");
  approval.mock.calls[2]![1]("accept");
  expect(write).not.toHaveBeenCalled();
});

test("Plan input transport replies once, rejects unsupported input, and invalidates resolved IDs", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  spawn.mockReturnValueOnce(child);
  stdin.once("end", () => child.emit("close"));
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const written: unknown[] = [];
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (packet.method === "initialize") send({ id: packet.id, result: {} });
    else if (!packet.method) written.push(packet);
  });
  const onUserInput = vi.fn<NonNullable<Parameters<typeof openAppServer>[0]["onUserInput"]>>();
  const server = await openAppServer({
    binary: resolve("codex.exe"),
    workspace: resolve("project"),
    onUserInput,
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
  });
  try {
    for (const id of [7, "7", "closed"])
      send({ method: "item/tool/requestUserInput", id, params: { threadId: "owner" } });
    send({ method: "serverRequest/resolved", params: { threadId: "owner", requestId: "closed" } });
    send({ method: "serverRequest/resolved", params: { threadId: "foreign", requestId: 7 } });
    const [[, answer], [, decline], [, stale]] = onUserInput.mock.calls;
    const answers = { choice: { answers: ["selected"] } };
    expect(stale(answers)).toBe(false);
    expect(decline()).toBe(true);
    expect(answer(answers)).toBe(true);
    expect(answer(answers)).toBe(false);
    expect(written).toEqual([
      { id: "7", error: { code: -32602, message: "User input is unavailable" } },
      { id: 7, result: { answers } },
    ]);
  } finally {
    await server.close();
  }
});

test("the plugin browse App Server permits detail and remote skill reads and blocks mutations", async () => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin, stdout });
  spawn.mockReturnValueOnce(child);
  stdin.once("end", () => child.emit("close"));
  const methods: string[] = [];
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    methods.push(packet.method);
    if (packet.id === undefined) return;
    const result =
      packet.method === "plugin/read"
        ? { plugin: { description: "Offline plugin" } }
        : packet.method === "plugin/skill/read"
          ? { contents: "# Offline skill" }
          : {};
    stdout.write(JSON.stringify({ id: packet.id, result }) + "\n");
  });
  const server = await openAppServer({
    binary: resolve("codex.exe"),
    workspace: resolve("project"),
    purpose: "plugin-browse",
    onNotification: vi.fn(),
    onDisconnect: vi.fn(),
  });
  try {
    await expect(server.request("plugin/read", { pluginName: "synthetic" })).resolves.toEqual({
      plugin: { description: "Offline plugin" },
    });
    await expect(
      server.request("plugin/skill/read", {
        remoteMarketplaceName: "remote-fixture",
        remotePluginId: "p~test",
        skillName: "review",
      }),
    ).resolves.toEqual({ contents: "# Offline skill" });
    await expect(server.request("fs/readFile", { path: "private" })).rejects.toThrow(
      "Unsupported plugin browse method",
    );
    await expect(server.request("plugin/install", { pluginName: "synthetic" })).rejects.toThrow(
      "Unsupported plugin browse method",
    );
    expect(methods).toContain("plugin/read");
    expect(methods).toContain("plugin/skill/read");
    expect(methods).not.toContain("fs/readFile");
    expect(methods).not.toContain("plugin/install");
  } finally {
    await server.close();
  }
});
