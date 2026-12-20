import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { externalAgentRequests } from "@host/app/window/rpc/externalAgentRequests.ts";
import { createAgentProfiles } from "@host/workspace/resources/agentProfiles.ts";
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
      id: "remote-id",
      contextId: "context",
      status: {
        state: messages.length === 1 ? "TASK_STATE_INPUT_REQUIRED" : "TASK_STATE_COMPLETED",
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
    const send = async (previousId?: string) => {
      const { ticket } = await request({
        ...scope,
        action: "prepare",
        profileId,
        text: "private prompt",
        previousId,
      });
      expect(messages).toHaveLength(previousId ? 1 : 0);
      if (!previousId)
        await expect(
          request({ ...scope, action: "confirm", ticket: superseded }),
        ).rejects.toThrow();
      const confirm = { ...scope, action: "confirm" as const, ticket: ticket! };
      await request(confirm);
      await expect(request(confirm)).rejects.toThrow();
    };
    await send();
    const list = async () => (await request({ ...scope, action: "list" })).rows[0];
    await vi.waitFor(async () => expect((await list()).state).toBe("waiting-input"));
    const id = (await list()).delegationId;
    await send(id);
    await vi.waitFor(async () => expect((await list()).state).toBe("completed"));
    expect(messages[1]).toMatchObject({ taskId: "remote-id", contextId: "context" });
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
    expect(calls).toEqual(["SendMessage", "SendMessage"]);
    expect((await restored({ ...scope, action: "get", id })).rows[0].state).toBe("completed");
    expect(calls.at(-1)).toBe("GetTask");
    await restored({ ...scope, action: "forget", id });
    expect((await open().externalAgentTask({ ...scope, action: "list" })).rows).toEqual([]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
