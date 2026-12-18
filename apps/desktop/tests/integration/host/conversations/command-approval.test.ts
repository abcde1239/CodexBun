import { EventEmitter } from "node:events";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openConversation } from "@host/codex/client/conversation.ts";
import type { CommandApprovalPrompt } from "@host/codex/turns/commandApprovals.ts";

const { spawn, confirm } = vi.hoisted(() => ({ spawn: vi.fn(), confirm: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn, execFile: vi.fn() }));

const cwd = realpathSync.native(process.cwd());
const command = `fixture --name 'two words' --literal='$example & x'`;
const approvalMethod = "item/commandExecution/requestApproval";
const live: Awaited<ReturnType<typeof openConversation>>[] = [];
afterEach(async () => {
  await Promise.all(live.splice(0).map((session) => session.close()));
  vi.resetAllMocks();
});

async function fixture(
  mode: "request-approval" | "auto-review" = "request-approval",
  threadId = "thread-A",
  inline = false,
  mcpConfig?: { explicit?: boolean; managed?: boolean },
) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    kill: () => child.emit("close"),
  });
  stdin.once("end", () => child.emit("close"));
  spawn.mockReturnValueOnce(child);
  const send = (packet: object) => stdout.write(JSON.stringify(packet) + "\n");
  const responses: unknown[] = [];
  let threadInstructions: string | undefined;
  let threadConfig: Record<string, unknown> | undefined;
  const started = Promise.withResolvers<number>();
  createInterface({ input: stdin }).on("line", (line) => {
    const packet = JSON.parse(line);
    if (packet.method === "initialized") return;
    if (packet.method === "turn/start") return started.resolve(packet.id);
    if (packet.method === "initialize" || packet.method === "turn/interrupt")
      return send({ id: packet.id, result: {} });
    if (packet.method === "config/read")
      return send({
        id: packet.id,
        result: {
          config: {
            developer_instructions: "Fixture project instructions.",
            ...(mcpConfig && { features: { mcp_lazy_stdio_startup: true } }),
          },
          origins: mcpConfig?.explicit ? { "features.mcp_lazy_stdio_startup": {} } : {},
        },
      });
    if (packet.method === "configRequirements/read")
      return send({
        id: packet.id,
        result: {
          requirements: mcpConfig?.managed
            ? { featureRequirements: { mcp_lazy_stdio_startup: true } }
            : null,
        },
      });
    if (packet.method === "thread/start") {
      threadInstructions = packet.params.developerInstructions;
      threadConfig = packet.params.config;
      return send({
        id: packet.id,
        result: {
          thread: { id: threadId, cwd },
          cwd,
          runtimeWorkspaceRoots: [cwd],
          activePermissionProfile: null,
          approvalPolicy: "on-request",
          approvalsReviewer: mode === "request-approval" ? "user" : "auto_review",
          sandbox: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
        },
      });
    }
    responses.push(packet);
  });
  const lifetime = new AbortController();
  const events = vi.fn();
  const session = await openConversation({
    workspace: cwd,
    binary: resolve("fixture-codex.exe"),
    mode,
    commandConsent: inline ? undefined : confirm,
    onEvent: events,
    signal: lifetime.signal,
  });
  live.push(session);
  const turn = session.sendMessage("fixture input");
  void turn.catch(() => {});
  const startId = await started.promise;
  const bind = async () => {
    send({ id: startId, result: { turn: { id: "turn-A" } } });
    await vi.waitFor(() =>
      expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "turn" })),
    );
  };
  const finish = () =>
    send({
      method: "turn/completed",
      params: { threadId, turn: { id: "turn-A", status: "completed" } },
    });
  function ask(id: string, extras: Record<string, unknown> = {}) {
    send({
      id,
      method: approvalMethod,
      params: {
        threadId,
        turnId: "turn-A",
        itemId: id,
        command,
        cwd,
        kind: "command",
        reason: "fixture execution exception",
        environmentId: "local",
        startedAtMs: 1,
        availableDecisions: ["accept", "cancel"],
        ...extras,
      },
    });
  }
  return {
    events,
    session,
    lifetime,
    bind,
    ask,
    send,
    responses,
    turn,
    finish,
    threadInstructions,
    threadConfig,
  };
}

const answer = (id: string, decision: string) => ({ id, result: { decision } });

test.each([{}, { explicit: true }, { managed: true }])(
  "eager MCP startup respects explicit settings and managed requirements %j",
  async (config: { explicit?: boolean; managed?: boolean }) => {
    const engine = await fixture("request-approval", "thread-A", false, config);
    expect(engine.threadConfig?.["features.mcp_lazy_stdio_startup"]).toBe(
      config.explicit || config.managed ? undefined : false,
    );
    await engine.bind();
    engine.finish();
    await engine.turn;
  },
);

test.each([true, false])(
  "an owned callback gets one exact native decision (%s)",
  async (allowed) => {
    confirm.mockResolvedValue(allowed);
    const engine = await fixture();
    expect(engine.threadInstructions).toContain("Fixture project instructions.");
    expect(engine.threadInstructions).toContain("Use the shell for ordinary commands");
    engine.ask("once", {
      proposedExecpolicyAmendment: ["fixture"],
      availableDecisions: [
        "accept",
        { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["fixture"] } },
        "cancel",
      ],
    });
    expect(confirm).not.toHaveBeenCalled();
    await engine.bind();
    await vi.waitFor(() =>
      expect(engine.responses).toEqual([answer("once", allowed ? "accept" : "decline")]),
    );
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      {
        command,
        cwd,
        reason: "fixture execution exception",
        threadId: "thread-A",
        hasRuleSuggestion: true,
      } satisfies CommandApprovalPrompt,
      expect.any(AbortSignal),
    );
    engine.ask("repeated-item", { itemId: "once" });
    expect(engine.responses.at(-1)).toEqual(answer("repeated-item", "decline"));
    expect(confirm).toHaveBeenCalledTimes(1);
    engine.finish();
    await engine.turn;
  },
);

test("declines other threads, turns and requests with unshown or unsupported scope", async () => {
  const engine = await fixture();
  await engine.bind();
  const cases = [
    { threadId: "another-thread" },
    { turnId: "another-turn" },
    { itemId: "" },
    { cwd: resolve(cwd, "..") },
    { additionalPermissions: { network: { enabled: true } } },
    { networkApprovalContext: { host: "fixture.invalid" } },
    { proposedNetworkPolicyAmendments: [] },
    { environmentId: "remote" },
    { approvalId: "bridge-callback" },
    { kind: "writeStdin" },
    { command: "line one\nline two" },
    { argv: ["unshown"] },
    { availableDecisions: ["acceptForSession", "cancel"] },
  ];
  cases.forEach((extras, i) => engine.ask(String(i), extras));
  expect(engine.responses).toEqual(cases.map((_, i) => answer(String(i), "decline")));
  expect(confirm).not.toHaveBeenCalled();
  engine.finish();
  await engine.turn;
});

test.each(["resolve", "item", "interrupt", "abort", "close", "turn"])(
  "invalidates native consent on %s before a late Yes",
  async (stale) => {
    const delayed = Promise.withResolvers<boolean>();
    let promptSignal: AbortSignal | undefined;
    confirm.mockImplementation((_, signal) => {
      promptSignal = signal;
      return delayed.promise;
    });
    const engine = await fixture();
    await engine.bind();
    engine.ask("stale");
    await vi.waitFor(() => expect(promptSignal).toBeDefined());
    if (stale === "resolve") {
      engine.send({
        method: "serverRequest/resolved",
        params: { requestId: "stale", threadId: "other" },
      });
      expect(promptSignal?.aborted).toBe(false);
      engine.send({
        method: "serverRequest/resolved",
        params: { requestId: "stale", threadId: "thread-A" },
      });
    } else if (stale === "item") {
      engine.send({
        method: "item/completed",
        params: {
          threadId: "thread-A",
          turnId: "turn-A",
          item: { id: "stale", type: "commandExecution" },
        },
      });
    } else if (stale === "interrupt") {
      await engine.session.interruptTurn({ threadId: "thread-A", turnId: "turn-A" });
    } else if (stale === "abort") {
      engine.lifetime.abort();
    } else if (stale === "close") {
      await engine.session.close();
    } else engine.finish();
    expect(promptSignal?.aborted).toBe(true);
    delayed.resolve(true);
    await delayed.promise;
    expect(engine.responses).toEqual(
      ["item", "interrupt", "close", "turn"].includes(stale) ? [answer("stale", "decline")] : [],
    );
  },
);

test("auto-review keeps default decline for a client callback without a native prompt", async () => {
  const engine = await fixture("auto-review");
  await engine.bind();
  engine.ask("unexpected");
  expect(engine.responses).toEqual([answer("unexpected", "decline")]);
  expect(confirm).not.toHaveBeenCalled();
  engine.finish();
  await engine.turn;
});

test("parallel conversations in the same directory present their own thread and route each response", async () => {
  const first = await fixture("request-approval", "thread-first");
  const second = await fixture("request-approval", "thread-second");
  await Promise.all([first.bind(), second.bind()]);
  const firstAnswer = Promise.withResolvers<boolean>();
  const secondAnswer = Promise.withResolvers<boolean>();
  confirm.mockImplementation((prompt: CommandApprovalPrompt) =>
    prompt.threadId === "thread-first" ? firstAnswer.promise : secondAnswer.promise,
  );
  first.ask("same-item-and-request-id");
  second.ask("same-item-and-request-id");
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
  secondAnswer.resolve(true);
  await vi.waitFor(() =>
    expect(second.responses).toEqual([answer("same-item-and-request-id", "accept")]),
  );
  expect(first.responses).toEqual([]);
  firstAnswer.resolve(false);
  await vi.waitFor(() =>
    expect(first.responses).toEqual([answer("same-item-and-request-id", "decline")]),
  );
  first.finish();
  second.finish();
  await Promise.all([first.turn, second.turn]);
});

test("prompts with the canonical project subdirectory and declines an outside directory", async () => {
  confirm.mockResolvedValue(true);
  const engine = await fixture();
  await engine.bind();
  const subdirectory = realpathSync.native(resolve(cwd, "apps"));
  engine.ask("outside", { cwd: resolve(cwd, "..") });
  engine.ask("missing", { cwd: resolve(cwd, "missing-approval-fixture-directory") });
  await vi.waitFor(() =>
    expect(engine.responses).toEqual([answer("outside", "decline"), answer("missing", "decline")]),
  );
  engine.ask("nested", { cwd: subdirectory });
  await vi.waitFor(() =>
    expect(engine.responses).toEqual([
      answer("outside", "decline"),
      answer("missing", "decline"),
      answer("nested", "accept"),
    ]),
  );
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ cwd: subdirectory }),
    expect.any(AbortSignal),
  );
  engine.finish();
  await engine.turn;
});

test("a replayed request ID on the same connection cannot prompt again or authorize another item", async () => {
  confirm.mockResolvedValue(true);
  const engine = await fixture();
  await engine.bind();
  engine.ask("duplicate");
  await vi.waitFor(() => expect(engine.responses).toEqual([answer("duplicate", "accept")]));
  engine.ask("duplicate", { itemId: "other" });
  await expect(engine.turn).rejects.toThrow("Duplicate or excessive command approval request IDs");
  expect(engine.responses).toEqual([answer("duplicate", "accept")]);
  expect(confirm).toHaveBeenCalledTimes(1);
});

test.each(["accept", "decline", "acceptForSession"] as const)(
  "an inline decision is scoped and consumed once (%s)",
  async (decision) => {
    const engine = await fixture("request-approval", "thread-A", true);
    await engine.bind();
    engine.ask(
      "inline",
      decision === "acceptForSession"
        ? { availableDecisions: ["accept", "acceptForSession", "decline"] }
        : {},
    );
    const event = await vi.waitFor(() => {
      const request = engine.events.mock.calls
        .map(([v]) => v)
        .find((v) => v.type === "commandApprovalRequested");
      expect(request?.command).toBe(command);
      return request;
    });
    const input = { ...event, decision, requestId: "request", workspacePath: cwd };
    expect(() => engine.session.decideCommandApproval({ ...input, itemId: "other" })).toThrow();
    if (decision !== "acceptForSession")
      expect(() =>
        engine.session.decideCommandApproval({ ...input, decision: "acceptForSession" }),
      ).toThrow();
    engine.session.decideCommandApproval(input);
    expect(() => engine.session.decideCommandApproval(input)).toThrow();
    await vi.waitFor(() => expect(engine.responses).toEqual([answer("inline", decision)]));
    expect(engine.events).toHaveBeenCalledWith(
      expect.objectContaining({ type: "commandApprovalClosed", approvalKey: event.approvalKey }),
    );
    engine.finish();
    await engine.turn;
  },
);

test.each([false, true])(
  "only an offered session approval may be selected (%s)",
  async (offered) => {
    const engine = await fixture("request-approval", "thread-A", true);
    await engine.bind();
    engine.ask("session", {
      availableDecisions: offered
        ? ["accept", "decline", "acceptForSession"]
        : ["accept", "decline"],
    });
    const request = await vi.waitFor(() => {
      const event = engine.events.mock.calls
        .map(([value]) => value)
        .find((value) => value.type === "commandApprovalRequested");
      expect(event?.allowSession).toBe(offered);
      return event;
    });
    const input = {
      ...request,
      workspacePath: cwd,
      requestId: "req",
      decision: "acceptForSession" as const,
    };
    if (offered) engine.session.decideCommandApproval(input);
    else {
      expect(() => engine.session.decideCommandApproval(input)).toThrow();
      engine.session.decideCommandApproval({ ...input, decision: "decline" });
    }
    await vi.waitFor(() =>
      expect(engine.responses).toEqual([
        answer("session", offered ? "acceptForSession" : "decline"),
      ]),
    );
    engine.finish();
    await engine.turn;
  },
);

test.each(["suggested", "offered", "mismatch", "missing"] as const)(
  "only the original offered command prefix can be approved (%s)",
  async (mode) => {
    const engine = await fixture("request-approval", "thread-A", true);
    await engine.bind();
    const prefix = ["fixture", "two words"];
    const amendment = { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } };
    engine.ask("prefix", {
      proposedExecpolicyAmendment: mode === "missing" ? undefined : prefix,
      availableDecisions:
        mode === "suggested"
          ? undefined
          : [
              "accept",
              "decline",
              mode === "mismatch"
                ? { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["fixture"] } }
                : amendment,
            ],
    });
    const event = await vi.waitFor(() => {
      const event = engine.events.mock.calls
        .map(([event]) => event)
        .find((event) => event.type === "commandApprovalRequested");
      expect(event).toBeDefined();
      return event;
    });
    const canRemember = mode === "suggested" || mode === "offered";
    expect(event.similarCommandPrefix).toEqual(canRemember ? prefix : undefined);
    const input = {
      ...event,
      workspacePath: cwd,
      requestId: "request",
      decision: "allowSimilar" as const,
      similarCommandPrefix: ["unrelated"],
    };
    if (canRemember) engine.session.decideCommandApproval(input);
    else {
      expect(() => engine.session.decideCommandApproval(input)).toThrow();
      engine.session.decideCommandApproval({ ...input, decision: "decline" });
    }
    await vi.waitFor(() =>
      expect(engine.responses).toEqual([
        { id: "prefix", result: { decision: canRemember ? amendment : "decline" } },
      ]),
    );
    expect(() => engine.session.decideCommandApproval(input)).toThrow();
    engine.finish();
    await engine.turn;
  },
);
