import { resolve } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { readMcpDirectory } from "@host/codex/resources/mcpDirectory";
import { openAppServer } from "@host/codex/client/appServer";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace";
vi.mock("@host/codex/client/appServer", () => ({ openAppServer: vi.fn() }));
test("MCP directory follows only inventory pages and returns display labels, never raw server payloads", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({
      data: [
        { name: "z", tools: { mcp__z__read: { description: "private" } }, httpOrigin: "private" },
      ],
      nextCursor: "opaque",
    })
    .mockResolvedValueOnce({ data: [{ name: "a", tools: {}, toolsError: "private" }] });
  const { signal } = new AbortController();
  expect(await readMcpDirectory(request, signal, "thread-1")).toEqual([
    { name: "a", tools: [], unavailable: true },
    { name: "z", tools: ["read"], unavailable: false },
  ]);
  expect(request.mock.calls).toEqual(
    [{}, { cursor: "opaque" }].map((extra) => [
      "mcpServerStatus/list",
      { threadId: "thread-1", detail: "toolsAndAuthOnly", limit: 50, ...extra },
      signal,
    ]),
  );
});
test("blank project directory: no thread, no turn, empty inventory and invalid responses are distinct", async () => {
  const workspacePath = resolve(".");
  const host = createWindowWorkspace(async () => [workspacePath]);
  const open = vi.mocked(openAppServer);
  const close = vi.fn(async () => {});
  const request = vi.fn().mockResolvedValue({ data: [] });
  open.mockResolvedValue({ request, close });
  try {
    await host.selectWorkspace();
    await expect(host.listMcpDirectory({ workspacePath: "wrong" })).rejects.toThrow();
    expect(open).not.toHaveBeenCalled();
    await expect(
      Promise.all([
        host.listMcpDirectory({ workspacePath }),
        host.listMcpDirectory({ workspacePath }),
      ]),
    ).resolves.toEqual([[], []]);
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.lastCall?.[0].purpose).toBe("mcp-directory");
    for (const bad of [{ data: null }, { data: [], nextCursor: "loop" }]) {
      request.mockResolvedValue(bad);
      await expect(host.listMcpDirectory({ workspacePath })).rejects.toThrow(
        "无法读取当前项目的 MCP 工具目录",
      );
    }
    expect(new Set(request.mock.calls.map((c) => c[0]))).toEqual(new Set(["mcpServerStatus/list"]));
    expect(close).toHaveBeenCalledTimes(3);
  } finally {
    await host.close();
  }
});

test("changing project cancels pending inventory and does not publish stale rows", async () => {
  const a = resolve(".");
  const host = createWindowWorkspace(
    vi
      .fn()
      .mockResolvedValueOnce([a])
      .mockResolvedValueOnce([resolve("other")]),
  );
  const started = Promise.withResolvers<AbortSignal>();
  const gate = Promise.withResolvers<{ data: unknown[] }>();
  const close = vi.fn(async () => {});
  const open = vi.mocked(openAppServer);
  open.mockResolvedValueOnce({
    request: async (_method, _params, receiptSignal) => {
      started.resolve(receiptSignal!);
      return gate.promise;
    },
    close,
  });
  try {
    await host.selectWorkspace();
    const stale = expect(host.listMcpDirectory({ workspacePath: a })).rejects.toThrow("无法读取");
    const receiptSignal = await started.promise;
    await host.selectWorkspace();
    await stale;
    expect(receiptSignal).toBe(open.mock.lastCall?.[0].signal);
    expect(receiptSignal.aborted).toBe(true);
    gate.resolve({ data: [] });
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
  } finally {
    gate.resolve({ data: [] });
    await host.close();
  }
});
