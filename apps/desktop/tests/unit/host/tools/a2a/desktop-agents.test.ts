import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { externalAgentRequests } from "@host/app/window/rpc/externalAgentRequests.ts";
import { createAgentProfiles } from "@host/workspace/resources/agentProfiles.ts";
import { createExternalAgentSessions } from "@host/workspace/resources/externalAgentSessions.ts";
import { createExternalDelegations } from "@host/workspace/resources/externalDelegations.ts";
import { peerOrigin } from "@host/tools/a2a/localTransport.ts";
const scope = { parentThreadId: "parent", workspacePath: "project" };
afterEach(() => vi.unstubAllGlobals());
test("only HTTPS or explicit loopback origins are accepted", () => {
  for (const url of [
    "http://example.com",
    "https://user@example.com",
    "https://example.com/path",
    "https://example.com?secret",
    "http://localhost",
  ])
    expect(() => peerOrigin(url)).toThrow();
  expect(peerOrigin("https://example.com")).toBe("https://example.com/");
});
test("capability discovery stays offline until an explicit check and forgets retired labels", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a2a-"));
  const owner = new AbortController();
  let value = "";
  const profiles = createAgentProfiles(dir, {
    get: async () => value,
    set: async (input) => {
      value = input.value;
    },
    delete: async () => true,
  });
  const bridge = externalAgentRequests(
    {
      bindExternalChildren: (_, parentThreadId, lifetime) =>
        createExternalDelegations({ parentThreadId, lifetime, assertCurrent() {} }),
    },
    dir,
    owner.signal,
    profiles,
  );
  let skills = [{ name: "Compare", description: "not for storage" }];
  let streaming = true;
  const methods: string[] = [];
  const negotiated: string[][] = [];
  const fetchCard = vi.fn(async (_url: string, init: RequestInit) => {
    if (typeof init.body === "string") {
      const { method, id } = JSON.parse(init.body);
      methods.push(method);
      negotiated.push(JSON.parse(init.body).params.configuration.acceptedOutputModes);
      return Response.json({
        id,
        jsonrpc: "2.0",
        result: { kind: "message", role: "agent", parts: [{ kind: "text", text: "answer" }] },
      });
    }
    return Response.json({
      name: "Peer",
      protocolVersion: "0.3.0",
      url: "https://peer.example/",
      skills,
      capabilities: { streaming },
      defaultOutputModes: streaming ? ["text/plain"] : ["application/json"],
    });
  });
  vi.stubGlobal("fetch", fetchCard);
  try {
    await bridge.externalAgentSettings({ action: "toggle", enabled: true });
    const {
      profiles: [profile],
    } = await bridge.externalAgentSettings({
      action: "add",
      address: "https://peer.example/",
      bearer: "fixture",
    });
    const tools = bridge.forProject(scope.workspacePath, async () => "deny");
    const list = () =>
      tools!.call(
        {
          name: "external_agent",
          arguments: { action: "list" },
          threadId: scope.parentThreadId,
          turnId: "turn",
          callId: "list",
        },
        owner.signal,
      );
    expect(await list()).toMatchObject({
      untrusted: true,
      profiles: [{ skillNames: ["Compare"] }],
    });
    expect(readFileSync(join(dir, "external-agents.v1.json"), "utf8")).not.toContain(
      "not for storage",
    );
    expect(fetchCard).toHaveBeenCalledTimes(1);
    const prepare = () =>
      bridge.externalAgentTask({
        ...scope,
        action: "prepare",
        profileId: profile.id,
        text: "task",
      });
    const confirm = (ticket: string) =>
      bridge.externalAgentTask({ ...scope, action: "confirm", ticket });
    const discovery = Promise.withResolvers<Response>();
    const entered = Promise.withResolvers<void>();
    fetchCard.mockImplementationOnce(async () => {
      entered.resolve();
      return discovery.promise;
    });
    const pending = prepare();
    await entered.promise;
    await bridge.externalAgentSettings({ action: "check", id: profile.id });
    discovery.resolve(
      Response.json({
        name: "Peer",
        protocolVersion: "0.3.0",
        url: "https://peer.example/",
        capabilities: { streaming },
        defaultOutputModes: ["text/markdown"],
      }),
    );
    await expect(pending).rejects.toThrow();
    const stale = await prepare();
    streaming = false;
    skills = [];
    await bridge.externalAgentSettings({ action: "check", id: profile.id });
    expect(JSON.stringify(await list())).not.toContain("Compare");
    expect(fetchCard).toHaveBeenCalledTimes(5);
    await expect(confirm(stale.ticket!)).rejects.toThrow();
    expect(methods).toEqual([]);
    const next = await prepare();
    await confirm(next.ticket!);
    expect(methods).toEqual(["message/send"]);
    expect(negotiated).toEqual([["application/json"]]);
    await vi.waitFor(async () =>
      expect(await list()).toMatchObject({ rows: [{ state: "completed" }] }),
    );
    streaming = true;
    await bridge.externalAgentSettings({ action: "check", id: profile.id });
    expect(await list()).toMatchObject({ rows: [{ state: "completed" }] });
  } finally {
    owner.abort();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("confirmation, continuation, isolated profile removal and explicit recovery without replay", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a2a-"));
  const vault = new Map<string, string>();
  const messages: unknown[] = [];
  const calls: string[] = [];
  const profiles = createAgentProfiles(dir, {
    get: async ({ name }) => vault.get(name) ?? null,
    set: async ({ name, value }) => {
      vault.set(name, value);
    },
    delete: async ({ name }) => vault.delete(name),
  });
  const open = () =>
    externalAgentRequests(
      {
        bindExternalChildren: (_, parentThreadId, lifetime) =>
          createExternalDelegations({ parentThreadId, lifetime, assertCurrent() {} }),
      },
      dir,
      new AbortController().signal,
      profiles,
    );
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (!options.body)
      return Response.json({
        name: "Peer",
        capabilities: { streaming: false },
        supportedInterfaces: [
          { protocolBinding: "JSONRPC", protocolVersion: "1.0", url: new URL(url).origin + "/" },
        ],
      });
    const { method, id, params } = JSON.parse(options.body as string);
    calls.push(method);
    if (params.message) messages.push(params.message);
    const task = {
      artifacts: [{ parts: [{ text: "代码".repeat(15000) + "end" }] }],
      id: messages.length < 3 || method === "GetTask" ? "remote-id" : "remote-next",
      contextId: "context",
      status: {
        state:
          method === "SendMessage" && messages.length % 2 === 1
            ? "TASK_STATE_INPUT_REQUIRED"
            : "TASK_STATE_COMPLETED",
      },
    };
    return Response.json({ id, jsonrpc: "2.0", result: method === "GetTask" ? task : { task } });
  });
  try {
    const { externalAgentSettings: settings, externalAgentTask: request } = open();
    expect(await settings({ action: "list" })).toEqual({ enabled: false, profiles: [] });
    await expect(
      request({ ...scope, action: "prepare", profileId: "x", text: "no" }),
    ).rejects.toThrow();
    await settings({ action: "toggle", enabled: true });
    const add = (address: string) => settings({ action: "add", address, bearer: "fixture-only" });
    await add("https://first.example");
    const data = await add("https://second.example");
    const profileId = data.profiles[0].id;
    expect(
      JSON.stringify(data) + readFileSync(join(dir, "external-agents.v1.json"), "utf8"),
    ).not.toContain("fixture-only");
    await expect(
      request({
        ...scope,
        action: "prepare",
        profileId,
        text: "Summarize",
        context: { kind: "file", path: "notes.md" },
      }),
    ).rejects.toThrow();
    expect(messages).toHaveLength(0);
    const other = open();
    const stale = await other.externalAgentTask({
      ...scope,
      action: "prepare",
      profileId,
      text: "stale",
    });
    await settings({ action: "toggle", enabled: false });
    await settings({ action: "toggle", enabled: true });
    await expect(
      other.externalAgentTask({ ...scope, action: "confirm", ticket: stale.ticket! }),
    ).rejects.toThrow();
    expect(messages).toHaveLength(0);
    // Concurrent previews share registration, but only the latest may publish a ticket.
    const target = vi.spyOn(profiles, "target");
    const preview = (text: string) => request({ ...scope, action: "prepare", profileId, text });
    const [older, newer] = await Promise.allSettled([preview("older"), preview("newer")]);
    expect(older.status).toBe("rejected");
    expect(target).toHaveBeenCalledTimes(1);
    if (newer.status !== "fulfilled" || !newer.value.ticket) throw Error("Missing latest preview");
    const superseded = newer.value.ticket;
    let sent = 0;
    const send = async (previousId?: string) => {
      const { ticket } = await request({
        ...scope,
        action: "prepare",
        profileId,
        text: "private prompt",
        previousId,
      });
      expect(messages).toHaveLength(sent);
      if (!previousId)
        await expect(
          request({ ...scope, action: "confirm", ticket: superseded }),
        ).rejects.toThrow();
      const confirm = { ...scope, action: "confirm" as const, ticket: ticket! };
      const reply = await request(confirm);
      expect(messages).toHaveLength(++sent);
      await expect(request(confirm)).rejects.toThrow();
      return reply;
    };
    const first = await send();
    const list = async () => (await request({ ...scope, action: "list" })).rows[0];
    await vi.waitFor(async () => expect((await list()).state).toBe("waiting-input"));
    const id = (await list()).delegationId;
    expect(first.delegationId).toBe(id);
    expect((await list()).result).toBeUndefined();
    const detail = await request({ ...scope, action: "list", detailId: id });
    expect(detail.rows[0].result).toEqual({ text: "代码".repeat(15000) + "end", truncated: false });
    expect((await send(id)).delegationId).toBe(id);
    await vi.waitFor(async () => expect((await list()).state).toBe("completed"));
    expect((await list()).previousId).toBeUndefined();
    expect((await list()).earlier).toBeUndefined();
    const continued = await request({ ...scope, action: "list", detailId: id });
    expect(continued.rows[0].earlier).toEqual([
      { task: "private prompt", answer: "代码".repeat(1024), partial: true },
    ]);
    expect(messages[1]).toMatchObject({ taskId: "remote-id", contextId: "context" });
    const next = await send(id);
    const nextId = next.delegationId!;
    expect(nextId).toBeDefined();
    expect(nextId).not.toBe(id);
    expect(next.rows.find((r) => r.delegationId === nextId)?.previousId).toBe(id);
    expect(messages[2]).toMatchObject({ contextId: "context" });
    expect(messages[2]).not.toHaveProperty("taskId");
    const nextRow = async () =>
      (await request({ ...scope, action: "list" })).rows.find((r) => r.delegationId === nextId);
    await vi.waitFor(async () =>
      expect(await nextRow()).toMatchObject({
        state: "waiting-input",
        previousId: id,
        canContinue: true,
      }),
    );
    expect((await send(nextId)).delegationId).toBe(nextId);
    expect(messages[3]).toMatchObject({ taskId: "remote-next", contextId: "context" });
    await vi.waitFor(async () =>
      expect(await nextRow()).toMatchObject({
        state: "completed",
        previousId: id,
        canContinue: true,
      }),
    );
    const reopened = open().externalAgentTask;
    const previous = (await reopened({ ...scope, action: "list" })).rows.find(
      (r) => r.delegationId === nextId,
    );
    expect(previous?.earlier).toBeUndefined();
    expect(previous).toMatchObject({
      previousId: id,
      recovered: true,
      state: "unknown",
      canContinue: false,
    });
    await request({ ...scope, action: "forget", id: nextId });
    await request({ ...scope, action: "prepare", profileId: data.profiles[1].id, text: "discard" });
    await settings({ action: "remove", id: data.profiles[1].id });
    expect((await list()).state).toBe("completed");
    const restored = open().externalAgentTask;
    expect((await restored({ ...scope, parentThreadId: "other", action: "list" })).rows).toEqual(
      [],
    );
    const result = await restored({ ...scope, action: "list" });
    expect(result.rows[0].state).toBe("unknown");
    expect(JSON.stringify(result)).not.toContain("remote-id");
    expect(readFileSync(join(dir, "external-handles.v1.json"), "utf8")).not.toContain(
      "private prompt",
    );
    expect(calls).toEqual(Array(4).fill("SendMessage"));
    expect((await restored({ ...scope, action: "get", id })).rows[0].state).toBe("completed");
    expect(calls.at(-1)).toBe("GetTask");
    // Discovery yields while a recovered handle is still removable from the list.
    const concurrent = open().externalAgentTask;
    const pending = concurrent({ ...scope, action: "get", id });
    await concurrent({ ...scope, action: "forget", id });
    await expect(pending).rejects.toThrow();
    expect((await concurrent({ ...scope, action: "list" })).rows).toEqual([]);
    expect(calls.filter((method) => method === "GetTask")).toHaveLength(1);
    await restored({ ...scope, action: "forget", id });
    expect((await open().externalAgentTask({ ...scope, action: "list" })).rows).toEqual([]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("checks the dispatch guard after reference validation, recovery and a pending control", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a2a-guard-"));
  const owner = new AbortController();
  const address = "http://localhost:8765/";
  const profiles = createAgentProfiles(dir, {
    get: async () => JSON.stringify([address, "fixture"]),
    set: async () => {},
    delete: async () => true,
  });
  const open = () =>
    createExternalAgentSessions(
      (_, parentThreadId, lifetime) =>
        createExternalDelegations({ parentThreadId, lifetime, assertCurrent() {} }),
      dir,
      owner.signal,
      profiles,
    );
  const { task: request, settings } = open();
  const localScope = { ...scope, workspacePath: dir };
  const calls: string[] = [];
  const checkStarted = Promise.withResolvers<void>();
  const releaseCheck = Promise.withResolvers<void>();
  let holdCheck = false;
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    if (!options.body)
      return Response.json({
        name: "Peer",
        capabilities: { streaming: false },
        supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: address }],
      });
    const { method, id } = JSON.parse(options.body as string);
    calls.push(method);
    if (method === "GetTask" && holdCheck) {
      checkStarted.resolve();
      await releaseCheck.promise;
    }
    const task = {
      id: "remote-id",
      contextId: "context",
      status: {
        state: method === "CancelTask" ? "TASK_STATE_CANCELED" : "TASK_STATE_INPUT_REQUIRED",
      },
    };
    return Response.json({
      id,
      jsonrpc: "2.0",
      result: method === "SendMessage" ? { task } : task,
    });
  });
  try {
    await settings({ action: "toggle", enabled: true });
    const profiles = await settings({ action: "add", address, bearer: "fixture" });
    writeFileSync(join(dir, "note.txt"), "original");
    const prepare = async () => {
      const { ticket } = await request({
        ...localScope,
        action: "prepare",
        profileId: profiles.profiles[0].id,
        text: "Summarize",
        context: { kind: "file", path: "note.txt" },
      });
      return { ...localScope, action: "confirm" as const, ticket: ticket! };
    };
    const interruptedConfirm = await prepare();
    const confirmation = new AbortController();
    const pendingConfirm = request(interruptedConfirm, () => confirmation.signal.throwIfAborted());
    confirmation.abort();
    await expect(pendingConfirm).rejects.toThrow();
    expect(calls).toEqual([]);
    expect((await request({ ...localScope, action: "list" })).rows).toEqual([]);
    await expect(request(interruptedConfirm)).rejects.toThrow();

    const { delegationId: id } = await request(await prepare());
    expect(id).toBeDefined();
    await vi.waitFor(async () =>
      expect((await request({ ...localScope, action: "list" })).rows[0]).toMatchObject({
        delegationId: id,
        state: "waiting-input",
        canContinue: true,
      }),
    );

    const recovered = open().task;
    const get = { ...localScope, action: "get" as const, id: id! };
    const recovery = new AbortController();
    const pendingRecovery = recovered(get, () => recovery.signal.throwIfAborted());
    recovery.abort();
    await expect(pendingRecovery).rejects.toThrow();
    expect(calls).toEqual(["SendMessage"]);

    holdCheck = true;
    const pendingGet = recovered(get);
    await checkStarted.promise;
    const cancel = { ...get, action: "cancel" as const };
    const cancellation = new AbortController();
    const checked = vi.fn(() => cancellation.signal.throwIfAborted());
    const pendingCancel = recovered(cancel, checked);
    expect(checked).not.toHaveBeenCalled();
    cancellation.abort();
    releaseCheck.resolve();
    await expect(pendingCancel).rejects.toThrow();
    expect((await pendingGet).rows[0].state).toBe("waiting-input");
    expect(calls).toEqual(["SendMessage", "GetTask"]);
    expect((await recovered(cancel)).rows[0].state).toBe("interrupted");
    expect(calls).toEqual(["SendMessage", "GetTask", "CancelTask"]);
  } finally {
    releaseCheck.resolve();
    owner.abort();
    rmSync(dir, { force: true, recursive: true });
  }
});

test("notifies once when each confirmation settles while its session is current", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a2a-settled-"));
  const owner = new AbortController();
  const address = "https://peer.example/";
  const profiles = createAgentProfiles(dir, {
    get: async () => JSON.stringify([address, "fixture"]),
    set: async () => {},
    delete: async () => true,
  });
  const outcomes = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  let dispatched = 0;
  const settled = vi
    .fn()
    .mockImplementationOnce(() => {
      throw Error("The refresh failed");
    })
    .mockImplementationOnce(async () => {
      throw Error("The async refresh failed");
    });
  const { task, settings } = createExternalAgentSessions(
    (_, parentThreadId, lifetime) => {
      const registry = createExternalDelegations({ parentThreadId, lifetime, assertCurrent() {} });
      vi.spyOn(registry, "prepare").mockImplementation((_peerId, text) => ({
        preview: { endpoint: address, name: "Peer", text },
        confirm: () => {
          const { promise: done } = outcomes[dispatched++];
          return { delegationId: `a2a:fixture-${dispatched}`, done };
        },
      }));
      return registry;
    },
    dir,
    owner.signal,
    profiles,
    settled,
  );
  vi.stubGlobal("fetch", async () =>
    Response.json({
      name: "Peer",
      capabilities: { streaming: false },
      supportedInterfaces: [{ protocolBinding: "JSONRPC", protocolVersion: "1.0", url: address }],
    }),
  );
  try {
    await settings({ action: "toggle", enabled: true });
    const { profiles } = await settings({ action: "add", address, bearer: "fixture" });
    const owners = [{}, {}, undefined];
    const previews = await Promise.all(
      owners.map((callOwner, i) =>
        task(
          {
            ...scope,
            action: "prepare",
            profileId: profiles[0].id,
            text: `Work ${i}`,
          },
          undefined,
          callOwner,
        ),
      ),
    );
    for (let i = 0; i < outcomes.length; i++) {
      const confirm = { ...scope, action: "confirm" as const, ticket: previews[i].ticket! };
      await expect(task(confirm, undefined, owners[(i + 1) % owners.length])).rejects.toThrow();
      expect((await task(confirm, undefined, owners[i])).delegationId).toBe(`a2a:fixture-${i + 1}`);
    }
    expect(settled).not.toHaveBeenCalled();
    outcomes[0].resolve();
    await outcomes[0].promise;
    expect(settled.mock.calls).toEqual([[scope]]);
    outcomes[1].reject(Error("Delegation failed"));
    await expect(outcomes[1].promise).rejects.toThrow("Delegation failed");
    expect(settled.mock.calls).toEqual([[scope], [scope]]);
    await settings({ action: "toggle", enabled: false });
    outcomes[2].resolve();
    await outcomes[2].promise;
    expect(settled).toHaveBeenCalledTimes(2);
  } finally {
    owner.abort();
    rmSync(dir, { force: true, recursive: true });
  }
});
