import { expect, test, vi } from "vite-plus/test";
import {
  createDesktopToolTurn,
  prepareDesktopToolSpecs,
} from "@host/codex/turns/desktopToolProtocol.ts";
import type { DesktopToolRequest } from "@host/platform/toolContract.ts";
import {
  externalAgentTool,
  type ExternalAgentTools,
} from "@host/workspace/resources/externalAgentTool.ts";
import type { AgentReply, AgentRow } from "@shared/conversation/externalAgents.ts";

type Deps = Parameters<typeof externalAgentTool>[0];
const scope = { workspacePath: "project-from-host", parentThreadId: "thread-from-host" };
const route = { kind: "a2a", workspacePath: scope.workspacePath, threadId: scope.parentThreadId };
const name = "external_agent";
const address = "http://127.0.0.1:4111/";
const id = "a2a:delegation";
const profileId = "configured-profile";
const text = "  Original user text\r\nSecond line.  ";
const send = { action: "send", profileId, text };
const row: AgentRow = {
  delegationId: id,
  profileId,
  name: "Peer",
  state: "running",
  canCheck: true,
  canContinue: false,
  cancelRequested: false,
};

function fixture(settlement?: Deps["settlement"]) {
  const events: string[] = [];
  const owner = new AbortController();
  const markDispatched = vi.fn(() => events.push("dispatch"));
  const settings = vi.fn<Deps["settings"]>(async () => ({
    enabled: true,
    profiles: [
      { id: profileId, name: "Peer", address, protocol: "1.0", streaming: true, bearer: "private" },
      {
        id: "second-profile",
        name: "https://second.example/",
        address: "https://second.example/",
        protocol: "0.3",
        streaming: false,
      },
    ],
  }));
  let rows = [row];
  const task = vi.fn<Deps["task"]>(async (request, guard) => {
    events.push(request.action);
    expect(request).toMatchObject(scope);
    switch (request.action) {
      case "prepare":
        return {
          rows,
          ticket: "private-ticket",
          ...((request.context || request.output) && {
            preview: `${request.text}\n\n${JSON.stringify({
              context: request.context,
              output: request.output && { root: scope.workspacePath, ...request.output },
            })}`,
          }),
        };
      case "confirm":
        guard?.();
        events.push("sent");
        return { rows, delegationId: id };
      case "cancel":
        guard?.();
        guard?.(); // Any downstream recheck must still validate the owner without remarking.
        events.push("cancel-requested");
        return { rows, cancelOutcome: "cancel-requested" };
      default:
        return { rows };
    }
  });
  const ask = vi.fn<Deps["ask"]>(async () => {
    events.push("ask");
    return "once";
  });
  const changed = vi.fn<Deps["changed"]>(() => events.push("changed"));
  const generation = {};
  const operation = vi.fn<Deps["operation"]>(() => generation);
  const tool = externalAgentTool(
    { settings, task, ask, changed, settlement, operation },
    scope.workspacePath,
  );
  function call(
    arguments_: unknown,
    assertCurrent?: Parameters<ExternalAgentTools["call"]>[2],
    overrides?: Partial<DesktopToolRequest>,
  ) {
    return tool.call(
      {
        name,
        arguments: arguments_,
        threadId: scope.parentThreadId,
        turnId: "turn",
        callId: "call",
        markDispatched,
        ...overrides,
      },
      owner.signal,
      assertCurrent,
    );
  }
  return {
    events,
    owner,
    markDispatched,
    operation,
    settings,
    task,
    ask,
    changed,
    tool,
    call,
    setRows: (next: AgentRow[]) => {
      rows = next;
    },
  };
}

test("registers one function and exposes only agent labels, policy and scoped summaries", async () => {
  const f = fixture();
  expect(prepareDesktopToolSpecs(f.tool.specs).map(({ name }) => name)).toEqual([name]);
  f.setRows([
    { ...row, previousId: "a2a:previous", task: "not a model field", preview: "not listed" },
  ]);
  expect(await f.call({ action: "list" })).toEqual({
    untrusted: true,
    profiles: [
      {
        id: profileId,
        name: "Peer",
        protocol: "1.0",
        streaming: true,
        allowsLocalPathSharing: true,
      },
      { id: "second-profile", protocol: "0.3", streaming: false, allowsLocalPathSharing: false },
    ],
    rows: [
      {
        delegationId: id,
        profileId,
        previousId: "a2a:previous",
        state: "running",
        canContinue: false,
        canCheck: true,
        cancelRequested: false,
      },
    ],
  });
  expect(f.task).toHaveBeenCalledWith({ ...scope, action: "list" });
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.markDispatched).not.toHaveBeenCalled();
});

test("rejects extra fields, invalid bounds and cross-session impersonation before touching dependencies", async () => {
  const f = fixture();
  const file = { kind: "file", path: "notes.md" };
  for (const invalid of [
    null,
    [],
    { action: "forget", id },
    { action: "list", offset: 0 },
    { ...send, workspacePath: "other" },
    { ...send, threadId: "other" },
    { ...send, ticket: "other" },
    { ...send, address },
    { ...send, bearer: "secret" },
    { ...send, text: "\n\t" },
    { ...send, text: "\u202eevil" },
    { ...send, text: "x".repeat(15001) },
    { ...send, context: { kind: "file", path: "../outside" } },
    { ...send, context: { kind: "file", path: "notes.md", contents: "forged" } },
    { ...send, context: { kind: "git-diff", path: "notes.md", group: "all" } },
    { ...send, previousId: id, context: { kind: "file", path: "notes.md" } },
    { ...send, references: [] },
    { ...send, references: { ...file } },
    { ...send, references: Array.from({ length: 9 }, () => file) },
    { ...send, references: [file, { ...file, root: scope.workspacePath }] },
    { ...send, references: [file, { ...file, contents: "forged" }] },
    { ...send, references: [file, { kind: "git-diff", path: "a.ts", group: "all" }] },
    { ...send, context: file, references: [file] },
    { ...send, previousId: id, references: [file] },
    { ...send, previousId: null },
    { action: "get", id: "foreign id", offset: -1 },
    { action: "get", id, offset: 1.5 },
    { action: "get", id, offset: 1, version: "bad-version" },
    { action: "wait", id, timeoutMs: 0 },
    { action: "wait", id, timeoutMs: 60001 },
    { action: "cancel", id, offset: 0 },
  ]) {
    await expect(f.call(invalid)).rejects.toMatchObject({ code: "invalid_arguments" });
  }
  await expect(f.call(send, undefined, { name: "other" })).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(f.task).not.toHaveBeenCalled();
  expect(f.settings).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
});

test("approves exact continuation text on the host route and confirms only that ticket", async () => {
  const f = fixture();
  const original = { ...send, previousId: id };
  await expect(f.call(original)).resolves.toEqual({ status: "dispatched", delegationId: id });
  expect(f.ask).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    `目标地址：${address}\n续接任务：${id}\n\n${text}`,
    f.owner.signal,
    false,
    route,
  );
  const callOwner = f.task.mock.calls[0][2];
  expect(callOwner).toBeDefined();
  expect(f.task).toHaveBeenNthCalledWith(
    1,
    { ...scope, ...original, action: "prepare" },
    undefined,
    callOwner,
  );
  expect(f.task).toHaveBeenNthCalledWith(
    2,
    { ...scope, action: "confirm", ticket: "private-ticket" },
    expect.any(Function),
    callOwner,
  );
  expect(f.events).toEqual(["prepare", "ask", "confirm", "dispatch", "sent", "changed"]);
  expect(f.changed).toHaveBeenCalledExactlyOnceWith(scope);
});

test.each([
  { kind: "file", path: "notes.md" },
  { kind: "git-diff", path: "src/a.ts", group: "staged" },
])(
  "approves the prepared text and exact context for $kind; remote profiles cannot take references",
  async (context) => {
    const f = fixture();
    await expect(f.call({ ...send, context })).resolves.toMatchObject({ delegationId: id });
    expect(f.ask.mock.calls[0]?.[1]).toBe(
      `目标地址：${address}\n\n${text}\n\n${JSON.stringify({ context })}`,
    );
    expect(f.task.mock.calls[0]?.[0]).toMatchObject({ action: "prepare", context });
    await expect(f.call({ ...send, profileId: "second-profile", context })).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(f.task).toHaveBeenCalledTimes(2);
    expect(f.ask).toHaveBeenCalledTimes(1);
  },
);

test("rejects a reference list for a remote peer before prepare or approval", async () => {
  const f = fixture();
  await expect(
    f.call({
      ...send,
      profileId: "second-profile",
      references: [{ kind: "file", path: "notes.md" }],
    }),
  ).rejects.toMatchObject({ code: "unavailable" });
  expect(f.task).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
});

const output = { kind: "new-file", path: "reports/result.md" } as const;

test.each(["once", "deny"] as const)(
  "shows the exact outbound output pointer before the user chooses %s",
  async (choice) => {
    const f = fixture();
    f.ask.mockResolvedValue(choice);
    const context = { kind: "file", path: "source.md" };
    const preview = `${text}\n\n${JSON.stringify({
      context,
      output: { root: scope.workspacePath, ...output },
    })}`;
    await expect(f.call({ ...send, context, output })).resolves.toEqual(
      choice === "once" ? { status: "dispatched", delegationId: id } : { status: "not-approved" },
    );
    expect(f.ask).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      `目标地址：${address}\n请求创建的项目相对路径：${output.path}（宿主不会读写文件或授予文件权限）\n\n${preview}`,
      f.owner.signal,
      false,
      route,
    );
    expect(f.task.mock.calls[0]?.[0]).toMatchObject({ action: "prepare", context, output });
    expect(f.task.mock.calls.map(([request]) => request.action)).toEqual(
      choice === "once" ? ["prepare", "confirm"] : ["prepare"],
    );
    expect(f.markDispatched).toHaveBeenCalledTimes(choice === "once" ? 1 : 0);
  },
);

test("rejects remote, continuation and malformed output destinations before approval", async () => {
  const f = fixture();
  for (const path of [
    "../result.md",
    "/result.md",
    "C:\\result.md",
    "file:///result.md",
    "reports/NUL.txt",
    "reports/.env.local",
  ]) {
    await expect(f.call({ ...send, output: { ...output, path } })).rejects.toMatchObject({
      code: "invalid_arguments",
    });
  }
  for (const args of [
    { ...send, previousId: id, output },
    { ...send, output: { ...output, root: scope.workspacePath } },
    { ...send, output: { ...output, kind: "uri" } },
  ]) {
    await expect(f.call(args)).rejects.toMatchObject({ code: "invalid_arguments" });
  }
  expect(f.settings).not.toHaveBeenCalled();
  await expect(f.call({ ...send, profileId: "second-profile", output })).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(f.task).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.markDispatched).not.toHaveBeenCalled();
});

test.each(["deny", "session"] as const)("%s cannot run either protected action", async (choice) => {
  const f = fixture();
  f.ask.mockResolvedValue(choice);
  await expect(f.call(send)).resolves.toEqual({ status: "not-approved" });
  await expect(f.call({ action: "cancel", id })).resolves.toEqual({ status: "not-approved" });
  expect(f.task.mock.calls.map(([request]) => request.action)).toEqual(["prepare", "list"]);
  expect(f.markDispatched).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

test("refreshes only the owning scope after cancel, without leaking the endpoint or claiming remote termination", async () => {
  const f = fixture();
  await expect(f.call({ action: "cancel", id })).resolves.toEqual({
    status: "cancel-requested",
    delegationId: id,
    remoteState: "unknown",
  });
  expect(f.ask).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    `目标地址：${address}\n\n取消请求：${JSON.stringify({ action: "cancel", id })}`,
    f.owner.signal,
    false,
    route,
  );
  expect(f.events).toEqual([
    "list",
    "ask",
    "list",
    "cancel",
    "dispatch",
    "cancel-requested",
    "changed",
  ]);
  expect(f.changed).toHaveBeenCalledExactlyOnceWith(scope);
});

test.each<NonNullable<AgentReply["cancelOutcome"]>>(["local-stop", "cancel-requested", "not-sent"])(
  "cancel reports %s from the session regardless of a dispatch marker",
  async (cancelOutcome) => {
    for (const mark of [false, true]) {
      const f = fixture();
      const work = f.task.getMockImplementation()!;
      f.task.mockImplementation(async (request, guard) => {
        if (request.action !== "cancel") return work(request, guard);
        if (mark) guard?.();
        return { rows: [{ ...row, state: "interrupted" }], cancelOutcome };
      });
      await expect(f.call({ action: "cancel", id })).resolves.toEqual({
        status: cancelOutcome,
        delegationId: id,
        ...(cancelOutcome !== "not-sent" && { remoteState: "unknown" }),
      });
      expect(f.markDispatched).toHaveBeenCalledTimes(Number(mark));
      if (cancelOutcome === "not-sent") expect(f.changed).not.toHaveBeenCalled();
      else expect(f.changed).toHaveBeenCalledExactlyOnceWith(scope);
    }
  },
);

test("unverified rows cannot obtain or reuse cancel approval", async () => {
  const f = fixture();
  f.setRows([{ ...row, unverified: true }]);
  await expect(f.call({ action: "cancel", id })).rejects.toMatchObject({ code: "unavailable" });
  expect(f.ask).not.toHaveBeenCalled();
  f.setRows([row]);
  f.ask.mockImplementationOnce(async () => {
    f.setRows([{ ...row, unverified: true }]);
    return "once";
  });
  await expect(f.call({ action: "cancel", id })).rejects.toMatchObject({ code: "unavailable" });
  expect(f.task.mock.calls.every(([request]) => request.action === "list")).toBe(true);
  expect(f.markDispatched).not.toHaveBeenCalled();
});

test.each(["identical", "same prefix", "at dispatch", "profile lookup"])(
  "rejects a replaced operation even with matching cancel text: %s",
  async (when) => {
    const f = fixture();
    const task = when === "same prefix" ? "a".repeat(239) + "…" : "same task";
    f.setRows([{ ...row, task, state: "waiting-input" }]);
    const replace = () => {
      f.operation.mockReturnValue({});
      f.setRows([{ ...row, task }]);
    };
    if (when === "profile lookup") {
      const settings = f.settings.getMockImplementation()!;
      f.settings.mockImplementationOnce(async (request) => {
        replace();
        return settings(request);
      });
    } else if (when === "at dispatch") {
      const original = f.task.getMockImplementation()!;
      f.task.mockImplementation(async (req, guard) => {
        if (req.action === "cancel") replace();
        return original(req, guard);
      });
    } else
      f.ask.mockImplementationOnce(async () => {
        replace();
        return "once";
      });
    await expect(f.call({ action: "cancel", id })).rejects.toMatchObject({ code: "unavailable" });
    expect(f.markDispatched).not.toHaveBeenCalled();
    if (when === "profile lookup") expect(f.ask).not.toHaveBeenCalled();
    expect(f.events).not.toContain("cancel-requested");
  },
);

test("missing or changed task identity cannot obtain or reuse a cancel approval", async () => {
  const f = fixture();
  await expect(f.call({ action: "cancel", id: "a2a:other" })).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(f.ask).not.toHaveBeenCalled();
  f.ask.mockImplementationOnce(async () => {
    f.setRows([{ ...row, task: "new continuation" }]);
    return "once";
  });
  await expect(f.call({ action: "cancel", id })).rejects.toMatchObject({ code: "unavailable" });
  expect(f.task.mock.calls.every(([request]) => request.action === "list")).toBe(true);
  expect(f.markDispatched).not.toHaveBeenCalled();
});

test.each(["send", "cancel"] as const)(
  "%s validates current ownership before and after approval and at dispatch",
  async (action) => {
    for (const when of ["pending approval", "guard", "initial"] as const) {
      const f = fixture();
      let owned = when !== "initial";
      const stale = vi.fn(() => {
        if (!owned) throw Error(`stale ${address}`);
      });
      const original = f.task.getMockImplementation()!;
      const mark = action === "send" ? "confirm" : "cancel";
      f.task.mockImplementation(async (request, guard) => {
        if (request.action === mark && when === "guard") owned = false;
        return original(request, guard);
      });
      f.ask.mockImplementationOnce(async () => {
        expect(stale).toHaveBeenCalled();
        if (when === "pending approval") owned = false;
        return "once";
      });
      await expect(f.call(action === "send" ? send : { action, id }, stale)).rejects.not.toThrow(
        address,
      );
      if (when === "initial") expect(f.ask).not.toHaveBeenCalled();
      if (when === "pending approval")
        expect(f.task.mock.calls.some(([r]) => r.action === mark)).toBe(false);
      expect(f.markDispatched).not.toHaveBeenCalled();
      expect(f.changed).not.toHaveBeenCalled();
    }
  },
);

test("aborting before the guard prevents dispatch even when the pending confirm later resumes", async () => {
  const f = fixture();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const original = f.task.getMockImplementation()!;
  f.task.mockImplementation(async (request, guard) => {
    if (request.action === "confirm") {
      entered.resolve();
      await resume.promise;
    }
    return original(request, guard);
  });
  const pending = f.call(send);
  await entered.promise;
  f.owner.abort();
  resume.resolve();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(f.markDispatched).not.toHaveBeenCalled();
  expect(f.changed).not.toHaveBeenCalled();
});

test("post-dispatch failures are effect-unknown and notify without exposing raw errors", async () => {
  const f = fixture();
  f.task
    .mockResolvedValueOnce({ rows: [], ticket: "private-ticket" })
    .mockImplementationOnce(async (_, guard) => {
      guard?.();
      throw Error(`private exception: ${address}`);
    });
  await expect(f.call(send)).resolves.toEqual({ status: "effect-unknown" });
  expect(f.changed).toHaveBeenCalledExactlyOnceWith(scope);
  expect(f.task).toHaveBeenCalledTimes(2);
});

test.each(["unknown", "running", "waiting-input", "waiting-auth"] as const)(
  "get checks %s once; paging reads the local observation without another remote request",
  async (state) => {
    const f = fixture();
    f.setRows([{ ...row, state }]);
    await expect(f.call({ action: "get", id })).resolves.toMatchObject({ state, untrusted: true });
    await f.call({ action: "get", id, offset: 0 });
    expect(f.task.mock.calls.map(([r]) => r.action)).toEqual(["list", "get", "list", "list"]);
    expect(f.markDispatched).not.toHaveBeenCalled();
  },
);

test("wait times out locally, avoids repeated short-interval reads, and aborts even during a slow read", async () => {
  const f = fixture();
  f.setRows([{ ...row, canCheck: false }]);
  const receipt = await f.call({ action: "wait", id, timeoutMs: 120 });
  expect(receipt).toMatchObject({ state: "running", timedOut: true });
  expect(receipt).not.toHaveProperty("localObservationEnded");
  expect(f.task).toHaveBeenCalledExactlyOnceWith({ ...scope, action: "list", detailId: id });
  const reading = Promise.withResolvers<void>();
  f.task.mockImplementationOnce(() => {
    reading.resolve();
    return new Promise(() => {});
  });
  const waiting = f.call({ action: "wait", id });
  await reading.promise;
  f.owner.abort();
  await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  expect(f.markDispatched).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
});

test("wait returns a running remote handle when local observation has ended, without querying it", async () => {
  const f = fixture();
  f.setRows([{ ...row, preview: "Latest local observation" }]);
  await expect(f.call({ action: "wait", id, timeoutMs: 120 })).resolves.toMatchObject({
    delegationId: id,
    state: "running",
    canCheck: true,
    timedOut: false,
    localObservationEnded: true,
    result: { text: "Latest local observation" },
  });
  expect(f.task).toHaveBeenCalledExactlyOnceWith({ ...scope, action: "list", detailId: id });
  expect(f.markDispatched).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
});

test("wait advertises its budget and accepts both timeout limits", async () => {
  const f = fixture();
  const [spec] = f.tool.specs;
  expect(spec.description).toContain("30 seconds by default");
  expect(spec.description).toContain("60 seconds");
  expect(spec.inputSchema).toMatchObject({
    properties: { timeoutMs: { type: "integer", minimum: 1, default: 30000, maximum: 60000 } },
  });
  f.setRows([{ ...row, state: "completed" }]);
  for (const timeoutMs of [1, 60000]) {
    const receipt = await f.call({ action: "wait", id, timeoutMs });
    expect(receipt).toMatchObject({ state: "completed", timedOut: false });
    expect(receipt).not.toHaveProperty("localObservationEnded");
  }
});

test("real desktop protocol serializes optional fields and pages exact escaped Unicode under 16 KiB", async () => {
  const f = fixture();
  const result = '字\u0000\n\\"🙂'.repeat(5000);
  f.setRows([{ ...row, state: "completed", result: { text: result, truncated: true } }]);
  const turn = createDesktopToolTurn(scope.parentThreadId, new Set([name]), f.tool.call);
  turn.bind("turn");
  let nextCall = 0;
  async function run(arguments_: unknown) {
    const receipt = await turn.request(
      {
        threadId: scope.parentThreadId,
        turnId: "turn",
        callId: `call-${nextCall++}`,
        namespace: null,
        tool: name,
        arguments: arguments_,
      },
      f.owner.signal,
    );
    expect(receipt.success).toBe(true);
    const payload = receipt.contentItems[0]?.text ?? "";
    expect(Buffer.byteLength(payload)).toBeLessThan(16 * 1024);
    return payload;
  }
  try {
    const first = await run({ action: "list" });
    expect(first).not.toContain(address);
    expect(first).not.toContain("private");
    expect(first).not.toContain("https://second.example/");
    await expect(run({ action: "wait", id })).resolves.toContain('"timedOut":false');
    async function page(args: { action: "get" | "wait"; offset: number; version?: string }) {
      return JSON.parse(await run({ id, ...args })) as {
        untrusted: boolean;
        result: {
          offset: number;
          nextOffset: number | null;
          version: string;
          truncated: boolean;
          text: string;
        };
      };
    }
    const initial = await page({ action: "get", offset: 0 });
    const { version, nextOffset } = initial.result;
    if (nextOffset === null) throw Error("Expected multiple pages");
    expect(version).toMatch(/^[a-f0-9]{64}$/);
    let assembled = "";
    let offset: number | null = 0;
    while (offset !== null) {
      const receipt = await page({ action: "get", offset, version });
      expect(receipt.untrusted).toBe(true);
      expect(receipt.result).toMatchObject({ offset, truncated: true, version });
      expect(receipt.result.text.length).toBeGreaterThan(0);
      assembled += receipt.result.text;
      if (receipt.result.nextOffset !== null)
        expect(receipt.result.nextOffset).toBe(assembled.length);
      offset = receipt.result.nextOffset;
    }
    expect(assembled).toBe(result);
    const continued = await page({ action: "wait", offset: nextOffset, version });
    expect(continued.result).toMatchObject({ offset: nextOffset, version });
    const changed = JSON.stringify({ status: "result-changed", delegationId: id });
    await expect(run({ action: "get", id, offset: nextOffset })).resolves.toBe(changed);
    const replacement = `另${result.slice(1)}`;
    f.setRows([{ ...row, state: "completed", result: { text: replacement, truncated: true } }]);
    for (const action of ["get", "wait"])
      await expect(run({ action, id, offset: nextOffset, version })).resolves.toBe(changed);
    const restarted = await page({ action: "get", offset: 0 });
    expect(restarted.result.version).not.toBe(version);
    expect(restarted.result.text.startsWith("另")).toBe(true);
    expect(f.task.mock.calls.every(([r]) => r.action === "list")).toBe(true);
  } finally {
    turn.close();
  }
});

test.each([false, true])(
  "the real protocol reports whether abort followed dispatch (%s) and never replays the call",
  async (dispatched) => {
    const f = fixture();
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const work = f.task.getMockImplementation()!;
    f.task.mockImplementation(async (action, guard) => {
      if (action.action !== "confirm") return work(action, guard);
      try {
        if (dispatched) guard?.();
        entered.resolve();
        await resume.promise;
        if (!dispatched) guard?.();
        return { rows: [row], delegationId: id };
      } finally {
        finished.resolve();
      }
    });
    const turn = createDesktopToolTurn(scope.parentThreadId, new Set([name]), f.tool.call);
    turn.bind("turn");
    const request = {
      threadId: scope.parentThreadId,
      turnId: "turn",
      callId: "one-send",
      namespace: null,
      tool: name,
      arguments: send,
    };
    try {
      const pending = turn.request(request, f.owner.signal);
      await entered.promise;
      f.owner.abort();
      const receipt = await pending;
      expect(receipt.success).toBe(false);
      expect(receipt.contentItems[0]?.text).toContain(
        dispatched ? "effect is unknown" : "stopped before dispatch",
      );
      resume.resolve();
      await finished.promise;
      await expect(turn.request(request, new AbortController().signal)).resolves.toEqual(receipt);
      expect(f.task.mock.calls.map(([action]) => action.action)).toEqual(["prepare", "confirm"]);
      if (dispatched) expect(f.changed).toHaveBeenCalledExactlyOnceWith(scope);
      else expect(f.changed).not.toHaveBeenCalled();
    } finally {
      resume.resolve();
      turn.close();
    }
  },
);

test("wait reads only on settlement for the exact scoped delegation, without a remote query", async () => {
  const active = new AbortController(),
    unrelated = new AbortController();
  const f = fixture((parent, key) =>
    key === id &&
    parent.workspacePath === scope.workspacePath &&
    parent.parentThreadId === scope.parentThreadId
      ? active.signal
      : unrelated.signal,
  );
  f.setRows([{ ...row, canCheck: false }]);
  const waiting = f.call({ action: "wait", id, timeoutMs: 250 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  unrelated.abort();
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(f.task).toHaveBeenCalledTimes(1);
  f.setRows([{ ...row, state: "completed" }]);
  active.abort();
  await expect(waiting).resolves.toMatchObject({ state: "completed", timedOut: false });
  expect(f.events).toEqual(["list", "list"]);
});

test.each([true, false])(
  "wait timeout samples fresh local progress without blocking on a slow refresh (%s)",
  async (slow) => {
    const active = new AbortController();
    const f = fixture(() => active.signal);
    f.task
      .mockResolvedValueOnce({ rows: [{ ...row, canCheck: false, preview: "initial" }] })
      .mockImplementationOnce(() =>
        slow
          ? new Promise<AgentReply>(() => {})
          : Promise.resolve({ rows: [{ ...row, canCheck: false, preview: "recent" }] }),
      );
    await expect(f.call({ action: "wait", id, timeoutMs: 30 })).resolves.toMatchObject({
      timedOut: true,
      result: { text: slow ? "initial" : "recent" },
    });
    expect(f.task).toHaveBeenCalledTimes(2);
    expect(active.signal.aborted).toBe(false);
  },
);

test("a historical result stays local and cannot be used to cancel or wait on a remote task", async () => {
  const f = fixture();
  f.setRows([{ ...row, historical: true, result: { text: "saved text", truncated: true } }]);
  await expect(f.call({ action: "get", id })).resolves.toMatchObject({
    historical: true,
    result: { text: "saved text", truncated: true },
  });
  await expect(f.call({ action: "wait", id })).resolves.toMatchObject({
    historical: true,
    timedOut: false,
  });
  await expect(f.call({ action: "cancel", id })).rejects.toMatchObject({ code: "unavailable" });
  expect(f.events).toEqual(["list", "list", "list"]);
  expect(f.ask).not.toHaveBeenCalled();
});
