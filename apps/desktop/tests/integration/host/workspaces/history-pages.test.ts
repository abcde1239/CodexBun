import { verifiedHistoryPage } from "@host/codex/threads/projectThreads/historyPages.ts";
import { realpathSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { readProjectThreadHistory } from "@host/codex/threads/projectThreads.ts";
import { fetchIndexedThreads } from "@host/codex/threads/projectThreads/discovery.ts";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { historyOutputs } from "@host/app/window/rpc/historyOutputs.ts";
vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const workspace = realpathSync.native(process.cwd()),
  threadId = "0198eb48-8953-7f24-9acc-000000000012";
function fixture(status = "completed", timed = true) {
  const meta = {
    id: threadId,
    source: "cli",
    cwd: workspace,
    ephemeral: false,
    updatedAt: 1234,
    status: { type: "notLoaded" },
    archived: false,
  };
  const turn = (id: string) => ({
    id,
    status,
    ...(timed ? { durationMs: 30 } : {}),
    items: [],
    itemsView: "full",
  });
  const request = vi.fn(async (method: string, p: Record<string, unknown>) => {
    if (method === "thread/list") return { data: [meta], nextCursor: null };
    if (method === "thread/read") {
      expect(p.includeTurns).toBe(false);
      return { thread: { ...meta, turns: [] } };
    }
    expect(method).toBe("thread/turns/list");
    expect(p).toMatchObject({
      threadId,
      sortDirection: "desc",
      itemsView: "full",
      limit: p.cursor ? 3 : 1,
    });
    return p.cursor
      ? { data: [turn("b"), turn("a")], nextCursor: null }
      : { data: [turn("c")], nextCursor: "private-cursor" };
  });
  vi.mocked(openAppServer).mockResolvedValue({ request, close: async () => {} });
  const read = (before?: string) =>
    readProjectThreadHistory(
      workspace,
      undefined,
      new AbortController().signal,
      threadId,
      true,
      [],
      undefined,
      undefined,
      undefined,
      { limit: before ? 3 : 1, before },
    );
  return { meta, request, read };
}
it("uses the index for directory reads and exact ownership checks for cached pages", async () => {
  const { request, meta, read } = fixture();
  await fetchIndexedThreads(workspace, undefined, new AbortController().signal);
  expect(request.mock.calls[0][1]).toMatchObject({
    useStateDbOnly: true,
    archived: false,
    currentAccountOnly: true,
  });
  const [head] = await read();
  expect(head.turnId).toBe("c");
  expect(head.historyBefore).toMatch(/^[a-f0-9]{64}$/);
  const count = () => request.mock.calls.filter(([m]) => m === "thread/turns/list").length;
  await read();
  expect(count()).toBe(1);
  meta.updatedAt++;
  await read();
  expect(count()).toBe(2);
  const earlier = await read(head.historyBefore);
  expect(earlier.map((t) => t.turnId)).toEqual(["a", "b"]);
  expect(earlier[0].historyBefore).toBeUndefined();
  await expect(read("private-cursor")).rejects.toThrow();
  meta.archived = true;
  await expect(read(head.historyBefore)).rejects.toThrow();
});
it.each([
  ["interrupted", 1],
  ["completed", 2],
  ["inProgress", 2],
] as const)("only briefly reuses explicit untimed interruptions: %s", async (status, count) => {
  const { read, request, meta } = fixture(status, false);
  await read();
  await read();
  expect(request.mock.calls.filter(([method]) => method === "thread/turns/list")).toHaveLength(
    count,
  );
  meta.updatedAt++;
  await read();
  expect(request.mock.calls.filter(([method]) => method === "thread/turns/list")).toHaveLength(
    count + 1,
  );
});
it("refuses to release a page if account visibility changes during the RPC", async () => {
  const { request, read } = fixture();
  const original = request.getMockImplementation()!;
  request.mockImplementation(async (method, p) => {
    const response = await original(method, p);
    if (method === "thread/turns/list")
      request.mockResolvedValueOnce({ data: [], nextCursor: null });
    return response;
  });
  await expect(read()).rejects.toThrow("History changed");
});
it("defers large completed command results without handing out cross-thread handles", () => {
  const vault = historyOutputs(),
    output = "x".repeat(10000);
  const [row] = vault.project(workspace, [
    {
      threadId,
      turnId: "a",
      status: "completed",
      prompt: "a",
      events: [
        {
          type: "commandCompleted",
          threadId,
          turnId: "a",
          itemId: "i",
          command: "log",
          cwd: workspace,
          exitCode: 0,
          status: "completed",
          aggregatedOutput: output,
        },
      ],
    },
  ]);
  const event = row.events[0];
  if (event.type !== "commandCompleted") throw Error();
  expect(event.aggregatedOutput).toBeNull();
  const key = event.deferredOutput!.ticket;
  expect(vault.lookup(workspace, threadId, key)).toBe(output);
  expect(() => vault.lookup(workspace, "other", key)).toThrow();
  vault.select(workspace, threadId);
  expect(vault.lookup(workspace, threadId, key)).toBe(output);
  vault.select(workspace, "short-unpaged-thread");
  expect(() => vault.lookup(workspace, threadId, key)).toThrow();
  vault.reset();
  expect(() => vault.lookup(workspace, threadId, key)).toThrow();
});

it("does not repopulate a refreshed head from a slower page of another size", async () => {
  const turn = (id: string) => ({
    id,
    itemsView: "full",
    items: [],
    status: "completed",
    durationMs: 12,
  });
  const slow = Promise.withResolvers<{ data: ReturnType<typeof turn>[] }>();
  const request = vi
    .fn()
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValue({ data: [turn("current")] });
  const server = { request, close: async () => {} };
  const meta = { id: threadId, updatedAt: 1234, status: { type: "notLoaded" } };
  const load = (fresh = false) =>
    verifiedHistoryPage(
      server,
      workspace,
      threadId,
      true,
      new AbortController().signal,
      { limit: fresh ? 4 : 1, fresh },
      async () => meta,
      async () => meta,
    );
  const old = load();
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  await load(true);
  slow.resolve({ data: [turn("old")] });
  await old;
  expect((await load())?.thread.turns).toEqual([turn("current")]);
  await load();
  expect(request).toHaveBeenCalledTimes(3);
});
it("does not cache an in-progress turn just because it contains elapsed time", async () => {
  const { read, request } = fixture("inProgress", true);
  await read();
  await read();
  expect(request.mock.calls.filter(([method]) => method === "thread/turns/list")).toHaveLength(2);
});

it("rechecks a cache hit invalidated during ownership confirmation even at the same timestamp", async () => {
  const turn = (id: string) => ({
    id,
    itemsView: "full",
    items: [],
    status: "completed",
    durationMs: 12,
  });
  const request = vi
    .fn()
    .mockResolvedValueOnce({ data: [turn("old")] })
    .mockResolvedValue({ data: [turn("current")] });
  const server = { request, close: async () => {} };
  const meta = { id: threadId, updatedAt: 1234, status: { type: "notLoaded" } };
  const gate = Promise.withResolvers<typeof meta>();
  const checking = Promise.withResolvers<void>();
  const load = (fresh = false, verify = async () => meta) =>
    verifiedHistoryPage(
      server,
      workspace,
      threadId,
      true,
      new AbortController().signal,
      { limit: 1, fresh },
      async () => meta,
      verify,
    );
  await load();
  let checks = 0;
  const cached = load(false, async () => {
    if (++checks !== 2) return meta;
    checking.resolve();
    return gate.promise;
  });
  await checking.promise;
  await load(true);
  gate.resolve(meta);
  expect((await cached)?.thread.turns).toEqual([turn("current")]);
  expect(request).toHaveBeenCalledTimes(3);
});
