import { isProgress } from "@codexbun/mobile-protocol/chats";
import { expect, it, vi } from "vite-plus/test";
import * as threads from "@host/codex/threads/projectThreads.ts";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import { mobileApprovals } from "@host/app/mobile/approvals.ts";
import { createMobilePublisher } from "@host/app/mobile/mobilePublisher.ts";

const workspacePath = process.cwd();
const threadId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const turn = { threadId, turnId: "turn" };
const op = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const source = { workspacePath, requestId: op };

function fixture() {
  const decideCommandApproval = vi.fn();
  const submitMessage = vi.fn();
  const catalog = { activeThreadId: threadId, threads: [{ id: threadId, title: "Chat" }] };
  const bridge = chatBridge(
    { getProjectThreads: async () => catalog, submitMessage, decideCommandApproval },
    { savedPaths: () => [workspacePath], projectThreads: () => catalog },
    vi.fn(),
  );
  return { bridge, submitMessage, decideCommandApproval };
}

async function start() {
  const { bridge, submitMessage } = fixture();
  const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
  const [{ id: route }] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const send = { action: "send", route, op, text: "Hello" };
  await bridge.dispatch(send);
  bridge.observe({ ...source, event: { type: "turn", ...turn } });
  return {
    bridge,
    route,
    send,
    submitMessage,
    progress: () => bridge.dispatch({ action: "progress", route, op }),
  };
}

it("reconciles a disconnected accepted turn by watch and poll without restart or resubmission", async () => {
  const read = vi
    .spyOn(threads, "readProjectTurnOutcome")
    .mockResolvedValueOnce("running")
    .mockResolvedValueOnce("completed");
  const { bridge, route, progress, send, submitMessage } = await start();
  try {
    bridge.observe({
      ...source,
      event: { type: "message", ...turn, itemId: "partial", text: "So far" },
    });
    bridge.observe({ ...source, event: { type: "error", message: "Disconnected" } });
    const frame = await bridge.stream(route, op, new AbortController().signal).json();
    expect(frame).toMatchObject({ status: "pending", reply: "So far", turnAccepted: true });
    expect(read).toHaveBeenCalledWith(
      workspacePath,
      undefined,
      expect.any(AbortSignal),
      threadId,
      turn.turnId,
      true,
      [threadId],
    );
    const result = await progress();
    expect(result).toMatchObject({ status: "completed", reply: "So far", turnAccepted: true });
    expect(await progress()).toEqual(result);
    expect(await bridge.dispatch(send)).toEqual(result);
    expect(read).toHaveBeenCalledTimes(2);
    expect(submitMessage).toHaveBeenCalledOnce();
  } finally {
    bridge.close();
    read.mockRestore();
  }
});

it("keeps the final answer in both live timeline and plain reply after long commentary", async () => {
  const { bridge, progress } = await start();
  try {
    bridge.observe({
      ...source,
      event: {
        ...turn,
        type: "message",
        phase: "commentary",
        itemId: "first",
        text: "x".repeat(8000),
      },
    });
    bridge.observe({
      ...source,
      event: { ...turn, type: "message", phase: "final_answer", itemId: "last", text: "Done" },
    });
    bridge.observe({ ...source, event: { ...turn, type: "completed", durationMs: 100 } });
    const value = await progress();
    if (!isProgress(value)) throw Error("Invalid progress");
    expect(value.timeline?.at(-1)).toMatchObject({ text: "Done", work: { durationMs: 100 } });
    expect(value.reply.endsWith("Done")).toBe(true);
  } finally {
    bridge.close();
  }
});

it("cancels a pending plugin review and its local prompt when the bridge closes", async () => {
  const owner = new AbortController();
  const inbox = mobileApprovals({}, owner.signal);
  const caller = new AbortController();
  const local = vi.fn((_signal: AbortSignal) => new Promise<never>(() => {}));
  const review = () => inbox.reviewPlugin(workspacePath, threadId, "Tool", caller.signal, local);
  try {
    const result = review();
    owner.abort();
    expect(local.mock.calls[0][0].aborted).toBe(true);
    expect(await result).toBe("deny");
    expect(inbox.list(workspacePath, threadId)).toEqual([]);
    expect(await review()).toBe("deny");
    expect(local).toHaveBeenCalledOnce();
  } finally {
    caller.abort();
  }
});

it("does not reopen a closed status publisher for late turn events", () => {
  const opened = vi.fn();
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      static CONNECTING = 0;
      constructor() {
        opened();
      }
      close() {}
    },
  );
  const publisher = createMobilePublisher({
    MOBILE_HOST_TOKEN: "t".repeat(32),
    MOBILE_PROJECT: workspacePath,
    MOBILE_SERVER_URL: "ws://localhost/host",
    MOBILE_DEVICE_ALIAS: "PC",
    MOBILE_TASK_ALIAS: "check",
  });
  try {
    expect(publisher).toBeDefined();
    publisher!.observe({ ...source, event: { ...turn, type: "turn" } });
    expect(opened).toHaveBeenCalledOnce();
    publisher!.close();
    publisher!.observe({ ...source, event: { ...turn, type: "completed" } });
    expect(opened).toHaveBeenCalledOnce();
  } finally {
    publisher?.close();
    vi.unstubAllGlobals();
  }
});

it.each(["refresh", "shutdown"])(
  "checks an in-flight side approval across bridge %s",
  async (race) => {
    const { bridge, decideCommandApproval } = fixture();
    try {
      const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
      const list = () =>
        bridge.dispatch({ action: "threads", route: project.id }) as Promise<{ id: string }[]>;
      bridge.observe({
        ...source,
        sideChat: true,
        event: {
          type: "commandApprovalRequested",
          threadId: "cccccccc-cccc-4ccc-accc-cccccccccccc",
          turnId: "side-turn",
          itemId: "command",
          approvalKey: "side-approval",
          command: "git status",
          cwd: workspacePath,
          reason: null,
          hasRuleSuggestion: false,
        },
      });
      const [, side] = await list();
      const decision = {
        action: "decideApproval",
        route: side.id,
        op: "side-approval",
        text: "decline",
      };
      const result = bridge.dispatch(decision, async () => {
        if (race === "shutdown") bridge.close();
        else await list();
      });
      if (race === "shutdown") {
        await expect(result).rejects.toThrow();
        expect(decideCommandApproval).not.toHaveBeenCalled();
        return;
      }
      await expect(result).resolves.toEqual({ answered: true });
      expect(decideCommandApproval).toHaveBeenCalledOnce();
      expect(await list()).toHaveLength(1);
    } finally {
      bridge.close();
    }
  },
);
