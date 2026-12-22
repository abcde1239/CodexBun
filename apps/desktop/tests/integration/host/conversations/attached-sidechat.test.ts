import { realpathSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createSideChat } from "@host/workspace/sidechat/controller.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const parent = "01900000-0000-7000-8000-000000000001";
const id = "01900000-0000-7000-8000-000000000002";
const cwd = realpathSync.native(".");
const input = {
  workspacePath: cwd,
  conversationId: "tab1",
  text: "New branch\nnext line",
  requestId: "one",
  parentThreadId: parent,
  expectedThreadId: null,
};
const row = (threadId: string) => ({
  ...readOnlyReceipt(threadId, cwd).thread,
  historyMode: "paginated",
  ephemeral: false,
  source: "vscode",
  parentThreadId: null,
  attachedToThreadId: threadId === parent ? null : parent,
  turns: [],
});
test("an attached turn with a lost receipt publishes an unknown error for its parent", async () => {
  const publish = vi.fn();
  const side = createSideChat({ publish });
  vi.mocked(openAppServer).mockImplementation(async ({ onNotification }) => ({
    close: async () => {},
    async request(method) {
      if (method === "thread/read") return { thread: row(parent) };
      if (method === "thread/list") return { data: [row(parent)], nextCursor: null };
      if (method === "thread/fork") return { ...readOnlyReceipt(id, cwd), thread: row(id) };
      if (method === "thread/name/set") return {};
      if (method !== "turn/start") throw Error(method);
      const turn = { id: "lost", status: "unknown" };
      onNotification({ method: "turn/completed", params: { threadId: id, turn } });
      return { turn };
    },
  }));
  try {
    await expect(side.send(input, undefined, vi.fn())).rejects.toThrow("无法核实原回合");
    expect(publish.mock.calls.map(([message]) => message)).toMatchObject([
      { event: { type: "turn", threadId: id, turnId: "lost" } },
      {
        requestId: input.requestId,
        sideChat: true,
        sideParent: parent,
        event: { type: "error", recoveryStatus: "unknown" },
      },
    ]);
  } finally {
    await side.close();
  }
});

test("a fresh side chat forks exactly once and another tab can resume it after closing", async () => {
  const methods: string[] = [];
  const authorize = vi.fn();
  let visible = true;
  vi.mocked(openAppServer).mockImplementation(async ({ onNotification }) => ({
    close: async () => {},
    async request(method, params) {
      methods.push(method);
      if (method === "thread/read") return { thread: row(parent) };
      if (method === "thread/list")
        return {
          data: visible ? [row("attachedToThreadId" in params ? id : parent)] : [],
          nextCursor: null,
        };
      if (method === "thread/name/set") {
        expect(params).toEqual({ threadId: id, name: "New branch" });
        return {};
      }
      if (method === "thread/fork" || method === "thread/resume")
        return { ...readOnlyReceipt(id, cwd), thread: row(id) };
      if (method !== "turn/start") throw Error(method);
      const turn = { id: "turn", status: "completed" };
      onNotification({ method: "turn/completed", params: { threadId: id, turn } });
      return { turn };
    },
  }));
  const side = createSideChat();
  try {
    await expect(side.send(input)).rejects.toThrow("归属");
    expect(methods).toEqual([]);
    const switched = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw new Error("已切换");
      });
    await expect(side.send(input, undefined, switched)).rejects.toThrow("已切换");
    await expect(side.send(input, undefined, switched)).rejects.toThrow("已切换");
    expect(methods).toEqual(["thread/read"]);
    await expect(side.send(input, undefined, authorize)).resolves.toMatchObject({ threadId: id });
    const resume = { ...input, conversationId: "tab2", requestId: "two", expectedThreadId: id };
    await expect(side.send(resume, undefined, authorize)).rejects.toThrow("其他标签页");
    await side.detach(cwd, input.conversationId);
    await expect(side.send(resume, undefined, authorize)).resolves.toMatchObject({ threadId: id });
    await expect(
      side.send({ ...input, expectedThreadId: id }, undefined, authorize),
    ).rejects.toThrow("其他标签页");
    await expect(
      side.send(
        { ...resume, parentThreadId: "01900000-0000-7000-8000-000000000003" },
        undefined,
        authorize,
      ),
    ).rejects.toThrow("已切换");
    visible = false;
    await expect(
      side.send(
        { ...resume, requestId: "renew", permissionMode: "request-approval" },
        undefined,
        authorize,
      ),
    ).rejects.toThrow("无法确认侧聊归属");
    expect(methods.at(-1)).toBe("thread/list");
    expect(
      methods.filter((m) =>
        ["thread/start", "thread/resume", "thread/fork", "thread/name/set", "turn/start"].includes(
          m,
        ),
      ),
    ).toEqual(["thread/fork", "thread/name/set", "turn/start", "thread/resume", "turn/start"]);
  } finally {
    await side.close();
  }
});
