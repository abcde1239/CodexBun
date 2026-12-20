import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import {
  assertAttachableParent,
  assertAttachedThread,
  listAttachedThreads,
  readAttachedThread,
} from "@host/codex/threads/attachedThreads.ts";
import { readRow } from "@host/codex/threads/projectThreads/discovery.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const parent = "0198eb48-8953-7f24-9acc-000000000011";
const other = "0198eb48-8953-7f24-9acc-000000000012";
const child = "0198eb48-8953-7f24-9acc-000000000021";
const second = "0198eb48-8953-7f24-9acc-000000000022";
const roots: string[] = [];

function setup() {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "attached-threads-")));
  roots.push(workspace);
  const outside = join(workspace, "different-worktree");
  mkdirSync(outside);
  const row = (id: string, owner: string | null = null) => ({
    id,
    cwd: workspace,
    source: "appServer",
    originator: "codexBun",
    name: null,
    preview: "",
    parentThreadId: null,
    attachedToThreadId: owner,
    ephemeral: false,
  });
  type Params = Record<string, unknown>;
  type Reply = (method: string, params: Params) => Promise<Packet["result"]> | Packet["result"];
  const defaultReply: Reply = (method) => {
    if (method !== "thread/list") throw Error(`Unexpected request: ${method}`);
    return { data: [row(parent)], nextCursor: null };
  };
  const use = (reply = defaultReply) => {
    const request = vi.fn(async (method: string, raw: object) => {
      const params = raw as Params;
      if (method === "thread/list") {
        expect(params).toMatchObject({ cwd: workspace, currentAccountOnly: true, archived: false });
        if (!params.attachedToThreadId) {
          expect(params.includedThreadIds).toEqual([parent]);
          return defaultReply(method, params);
        }
      }
      return reply(method, params);
    });
    const close = vi.fn(async () => {});
    vi.mocked(openAppServer).mockResolvedValue({ request, close });
    return { request, close };
  };
  return { workspace, outside, row, use };
}

afterEach(() => {
  vi.resetAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("lists only durable independent attachments for the canonical active-account workspace across pages", async () => {
  const { workspace, outside, row, use } = setup();
  const { request, close } = use((method, params) => {
    expect(method).toBe("thread/list");
    expect(params.attachedToThreadId).toBe(parent);
    expect(params.sourceKinds).toContain("appServer");
    expect(params).not.toHaveProperty("parentThreadId");
    return params.cursor
      ? { data: [row(child, parent), row(second, parent)], nextCursor: null }
      : {
          data: [
            { ...row(child, parent), name: " Side title\nsecond line " },
            row(other, second),
            row(parent, parent),
            { ...row(other, parent), cwd: outside },
            { ...row(other, parent), ephemeral: true },
            { ...row(other, parent), archived: true },
            { ...row(other, parent), parentThreadId: parent },
            { ...row(other, parent), source: { subAgent: "review" } },
          ],
          nextCursor: "next",
        };
  });
  expect(await listAttachedThreads(`${workspace}/.`, parent, "custom-codex")).toEqual([
    { id: child, title: "Side title" },
    { id: second, title: "未命名会话" },
  ]);
  expect(openAppServer).toHaveBeenCalledWith(
    expect.objectContaining({ workspace, binary: "custom-codex", purpose: "thread-history" }),
  );
  expect(request).toHaveBeenCalledTimes(3);
  expect(close).toHaveBeenCalledOnce();
});

test.each(["wrong workspace", "wrong ID", "subagent", "attached", "archived", "ephemeral"])(
  "rejects an invalid parent receipt (%s) without requesting attachments",
  async (kind) => {
    const { workspace, outside, row } = setup();
    const changes: Record<string, object> = {
      "wrong workspace": { cwd: outside },
      "wrong ID": { id: other },
      subagent: { source: { subAgent: "compact" } },
      attached: { attachedToThreadId: other },
      archived: { archived: true },
      ephemeral: { ephemeral: true },
    };
    const request = vi.fn(async () => ({ data: [{ ...row(parent), ...changes[kind] }] }));
    const close = vi.fn(async () => {});
    vi.mocked(openAppServer).mockResolvedValue({ request, close });
    expect(await listAttachedThreads(workspace, parent)).toEqual([]);
    await expect(assertAttachedThread(workspace, parent, child)).rejects.toThrow("侧聊不可用");
    expect(request).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(2);
  },
);

test.each(["rejects", "ignores"])(
  "an older server that %s the filter grants no authority",
  async (kind) => {
    const { workspace, row, use } = setup();
    const { request } = use(() => {
      if (kind === "rejects") throw Error("thread/list: unknown field `attachedToThreadId`");
      return { data: [{ ...row(child), attachedToThreadId: undefined }], nextCursor: null };
    });
    expect(await listAttachedThreads(workspace, parent)).toEqual([]);
    await expect(assertAttachedThread(workspace, parent, child)).rejects.toThrow("侧聊不可用");
    await expect(readAttachedThread(workspace, parent, child)).rejects.toThrow("侧聊不可用");
    expect(request.mock.calls.every(([method]) => method === "thread/list")).toBe(true);
  },
);

test("assertion requires an exact scoped receipt, not a fork source or a different attachment", async () => {
  const { workspace, row, use } = setup();
  const { request } = use((method, params) => {
    expect(method).toBe("thread/list");
    expect(params).toMatchObject({ attachedToThreadId: parent, includedThreadIds: [child] });
    return { data: [row(child, parent)], nextCursor: null };
  });
  await expect(assertAttachedThread(workspace, parent, child)).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
  use(() => ({ data: [{ ...row(child, other), forkedFromId: parent }], nextCursor: null }));
  await expect(assertAttachedThread(workspace, parent, child)).rejects.toThrow("侧聊不可用");
});

test("reopens bounded history with an opaque, attachment-verified cursor", async () => {
  const { workspace, row, use } = setup();
  const turn = (id: string) => ({ id, status: "completed", itemsView: "full", items: [] });
  const { request } = use((method, params) => {
    expect(params).toMatchObject(
      method === "thread/list"
        ? { includedThreadIds: [child], attachedToThreadId: parent }
        : { threadId: child },
    );
    switch (method) {
      case "thread/list":
        return { data: [row(child, parent)], nextCursor: null };
      case "thread/read":
        expect(params.includeTurns).toBe(false);
        return { thread: row(child, parent) };
      case "thread/turns/list":
        expect(params).toMatchObject({ limit: 4, itemsView: "full", sortDirection: "desc" });
        return params.cursor
          ? (expect(params.cursor).toBe("private-server-cursor"),
            {
              data: [turn("older")],
              nextCursor: null,
            })
          : { data: [turn("new"), turn("earlier")], nextCursor: "private-server-cursor" };
      default:
        throw Error(`Unexpected request: ${method}`);
    }
  });
  const answers = [{ itemId: "answer", questions: [] }];
  const read = vi.fn(() => new Map([["new", answers]]));
  const head = await readAttachedThread(workspace, parent, child, undefined, undefined, {
    matches: () => false,
    remember: () => false,
    answeredQuestions: { remember: vi.fn(), read },
  });
  expect(read).toHaveBeenCalledWith(workspace, child, new Set(["new", "earlier"]));
  expect(head[1].answeredQuestions).toEqual(answers);
  expect(head.map((entry) => entry.turnId)).toEqual(["earlier", "new"]);
  expect(head[0].historyBefore).toBeTruthy();
  expect(head[0].historyBefore).not.toBe("private-server-cursor");
  await expect(
    readAttachedThread(workspace, parent, child, undefined, head[0].historyBefore),
  ).resolves.toMatchObject([{ threadId: child, turnId: "older" }]);
  await expect(
    readAttachedThread(workspace, parent, child, undefined, "private-server-cursor"),
  ).rejects.toThrow();
  expect(request.mock.calls.filter(([method]) => method === "thread/turns/list")).toHaveLength(2);
});

test.each(["metadata", "recheck", "unsupported page"])(
  "history is not released after a failed %s",
  async (kind) => {
    const { workspace, row, use } = setup();
    let readPage = false;
    use((method, params) => {
      if (method === "thread/list") {
        return { data: [row(child, kind === "recheck" && readPage ? other : parent)] };
      }
      if (method === "thread/read") {
        expect(params.includeTurns).toBe(false);
        return { thread: row(child, kind === "metadata" ? other : parent) };
      }
      expect(method).toBe("thread/turns/list");
      readPage = true;
      if (kind === "unsupported page") throw Error("method not found");
      return { data: [], nextCursor: null };
    });
    await expect(readAttachedThread(workspace, parent, child)).rejects.toThrow();
    expect(readPage).toBe(kind !== "metadata");
  },
);

test("ordinary project discovery hides attached rows even when a registered thread is requested", async () => {
  const { workspace, row } = setup();
  expect(await readRow(row(child, parent), workspace, true)).toBeUndefined();
  expect(await readRow(row(child), workspace, true)).toMatchObject({ id: child });
  expect(
    await readRow({ ...row(child), attachedToThreadId: undefined }, workspace, true),
  ).toMatchObject({ id: child });
});

test("admits an empty paginated root before it appears in thread/list", async () => {
  const { workspace, row, use } = setup();
  const { request } = use((method, params) => {
    expect(method).toBe("thread/read");
    expect(params).toEqual({ threadId: parent, includeTurns: false });
    return { thread: { ...row(parent), historyMode: "paginated" } };
  });
  await expect(assertAttachableParent(workspace, parent, "custom-codex")).resolves.toBeUndefined();
  expect(request).toHaveBeenCalledOnce();
});

test.each([
  ["legacy CLI", { attachedToThreadId: undefined, historyMode: undefined }],
  ["missing explicit attachment field", { attachedToThreadId: undefined }],
  ["legacy history", { historyMode: "legacy" }],
  ["attached parent", { attachedToThreadId: other }],
  ["non-root metadata", { parentThreadId: other }],
  ["missing root metadata", { parentThreadId: undefined }],
  ["subagent source", { source: { subAgent: "review" } }],
  ["ephemeral parent", { ephemeral: true }],
  ["wrong parent ID", { id: other }],
])("does not authorize a fork from %s", async (_reason, changes) => {
  const { workspace, row, use } = setup();
  use(() => ({ thread: { ...row(parent), historyMode: "paginated", ...changes } }));
  await expect(assertAttachableParent(workspace, parent)).rejects.toThrow("侧聊不可用");
});

test("does not authorize a fork from a different canonical worktree", async () => {
  const { workspace, outside, row, use } = setup();
  use(() => ({ thread: { ...row(parent), historyMode: "paginated", cwd: outside } }));
  await expect(assertAttachableParent(workspace, parent)).rejects.toThrow("侧聊不可用");
});
