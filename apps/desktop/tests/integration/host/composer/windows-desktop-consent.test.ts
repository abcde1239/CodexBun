import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { expect, test, vi } from "vite-plus/test";
import { confirmPluginToolCall } from "@host/codex/resources/pluginToolConsent.ts";
import { verifiedToolSource, pluginToolPolicy } from "@host/codex/resources/pluginToolPolicy.ts";

const source = {
  plugin: "example@test",
  environment: null,
  fingerprint: "test-schema",
};
test("retired GUI integrations cannot use generic MCP approvals", () => {
  const row = {
    name: "windows-desktop",
    pluginId: source.plugin,
    tools: { Clipboard: { name: "Clipboard", inputSchema: { type: "object" } } },
  };
  const read = (data: unknown[]) => verifiedToolSource({ data }, row.name, "Clipboard");
  const owner = read([row]);
  expect(owner?.plugin).toBe(source.plugin);
  expect(read([row, row])).toBeUndefined();
  expect(read([{ ...row, toolsError: "offline" }])).toBeUndefined();
  expect(read([{ ...row, environmentId: "other" }])).toBeUndefined();
  const bare = { data: [{ ...row, pluginId: null }] };
  expect(verifiedToolSource(bare, row.name, "Clipboard")).toBeUndefined();
  const standalone = (command: string) =>
    verifiedToolSource(bare, row.name, "Clipboard", null, { command });
  const a = standalone("a.exe");
  const b = standalone("b.exe");
  expect(a?.fingerprint).toBeTruthy();
  expect(b?.fingerprint).toBeTruthy();
  expect(a?.fingerprint).not.toBe(b?.fingerprint);
  expect(pluginToolPolicy(owner, row.name, { persist: "session" })).toMatchObject({
    denied: true,
    remember: false,
  });
  expect(
    pluginToolPolicy({ ...source, plugin: "windows-desktop@codexbun-local" }, "alias", {}).denied,
  ).toBe(true);
  expect(pluginToolPolicy(a, "docs", { persist: "session" }).remember).toBe(true);
});

test("remembered consent follows the tool across arguments only within its thread and approval policy", async () => {
  const confirm = vi.fn(async () => true);
  const choose = vi.fn<() => Promise<"session" | "once">>().mockResolvedValue("session");
  const options = { choose, grants: new Set<string>() };
  const owner = new AbortController();
  let live = true;
  const call = (
    tool: string,
    args: object,
    threadId = "thread",
    serverName = "example",
    meta = { persist: "session" } as Record<string, unknown>,
  ) =>
    confirmPluginToolCall(
      {
        mode: "form",
        threadId,
        serverName,
        message: "Review operation",
        requestedSchema: { type: "object", properties: {} },
        _meta: {
          codex_approval_kind: "mcp_tool_call",
          tool_name: tool,
          tool_params: args,
          ...meta,
        },
      },
      () => live,
      confirm,
      owner.signal,
      {
        ...options,
        source: serverName === "example" ? source : { ...source, plugin: "docs@test" },
      },
    );
  choose.mockResolvedValueOnce("once");
  await call("Snapshot", { display: [0] });
  await call("Snapshot", { display: [0] });
  await call("Snapshot", { display: [0] });
  expect(choose).toHaveBeenCalledTimes(2);
  await call("Snapshot", { display: [1] });
  await call("Snapshot", { display: [0] }, "other");
  expect(choose).toHaveBeenCalledTimes(3);
  expect(await call("Click", { label: 1 })).toBe(true);
  expect(await call("Click", { label: 2 })).toBe(true);
  expect(choose).toHaveBeenCalledTimes(4);
  expect(await call("Type", { text: "demo" })).toBe(true);
  expect(choose).toHaveBeenCalledTimes(5);
  expect(confirm).not.toHaveBeenCalled();
  const hints = { persist: "session" };
  await call("list", {}, "thread", "docs", hints);
  await call("list", {}, "thread", "docs", hints);
  expect(choose).toHaveBeenCalledTimes(6);
  expect(await call("list", {}, "thread", "docs", { ...hints, codex_sensitive_action: true })).toBe(
    false,
  );
  expect(choose).toHaveBeenLastCalledWith(expect.any(String), owner.signal, false, false);
  choose.mockImplementationOnce(async () => {
    live = false;
    return "session";
  });
  expect(await call("Click", {}, "different-thread")).toBe(false);
  live = true;
  await call("Click", {}, "different-thread");
  expect(choose).toHaveBeenCalledTimes(9);
  owner.abort();
  expect(await call("Snapshot", { display: [2] })).toBe(false);
});

test("a phone session grant survives a host restart and stays scoped to the project and thread", async () => {
  const root = mkdtempSync(join(tmpdir(), "plugin-consent-"));
  try {
    const review = vi.fn(async () => "session" as const);
    const run = (project: string, threadId: string, label: number) =>
      confirmPluginToolCall(
        {
          threadId,
          mode: "form",
          serverName: "example",
          requestedSchema: { type: "object", properties: {} },
          _meta: {
            codex_approval_kind: "mcp_tool_call",
            persist: "session",
            tool_name: "Click",
            tool_params: { label },
          },
        },
        () => true,
        async () => false,
        new AbortController().signal,
        { source, grants: createThreadStore(root).pluginGrants(project, threadId), review },
      );
    expect(await run("project", "chat", 1)).toBe(true);
    expect(await run("project", "chat", 2)).toBe(true);
    expect(review).toHaveBeenCalledTimes(1);
    expect(review.mock.calls[0]).toEqual([
      expect.any(String),
      expect.any(AbortSignal),
      expect.any(Function),
      true,
    ]);
    await run("project", "other", 2);
    await run("other", "chat", 2);
    expect(review).toHaveBeenCalledTimes(3);
    const settings = createThreadStore(root);
    const store = settings.pluginGrants("project", "chat");
    const [item] = store.list();
    expect(store.revoke(item.id)).toBe(true);
    expect(store.revoke(item.id)).toBe(false);
    expect(settings.pluginGrants("other", "chat").list()).toHaveLength(1);
    await run("project", "chat", 3);
    expect(review).toHaveBeenCalledTimes(4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Generic plugin consent is one shot and tied to the live turn and complete arguments", async () => {
  const params = {
    message: "Review operation",
    mode: "form",
    serverName: "example",
    requestedSchema: { type: "object", properties: {} },
    _meta: {
      codex_approval_kind: "mcp_tool_call",
      tool_name: "Type",
      tool_params: { text: "sample" },
    },
  };
  const signal = new AbortController().signal;
  const confirm = vi.fn(async () => true);
  await expect(confirmPluginToolCall(params, () => true, confirm, signal)).resolves.toBe(true);
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('"text":"sample"') }),
    signal,
  );
  await expect(
    confirmPluginToolCall(
      params,
      () => true,
      async () => false,
      signal,
    ),
  ).resolves.toBe(false);
  let current = true;
  await expect(
    confirmPluginToolCall(
      params,
      () => current,
      async () => {
        current = false;
        return true;
      },
      signal,
    ),
  ).resolves.toBe(false);
  await expect(
    confirmPluginToolCall({ ...params, mode: "url" }, () => true, confirm, signal),
  ).resolves.toBe(false);
  await expect(
    confirmPluginToolCall(
      { ...params, message: undefined, serverName: "other" },
      () => true,
      confirm,
      signal,
    ),
  ).resolves.toBe(false);
  expect(confirm).toHaveBeenCalledTimes(1);
});
