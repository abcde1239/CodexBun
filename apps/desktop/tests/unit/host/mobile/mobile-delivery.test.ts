import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unzipSync } from "fflate";
import { isProgress } from "@codexbun/mobile-protocol/chats";
import { expect, it, vi } from "vite-plus/test";
import * as threads from "@host/codex/threads/projectThreads.ts";
import { listenChatBridge } from "@host/app/mobile/listenChatBridge.ts";
import { createDiagnostics } from "@host/app/observability/diagnostics.ts";
import {
  emitExecutionObservation,
  takeMobileExecutionTrace,
} from "@host/orchestration/execution/observation.ts";
import type { SubmitMessage } from "@shared/conversation/conversation.ts";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import { mobileApprovals } from "@host/app/mobile/approvals.ts";
import { createMobilePublisher } from "@host/app/mobile/mobilePublisher.ts";

const workspacePath = process.cwd();
const threadId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const turn = { threadId, turnId: "turn" };
const op = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const source = { workspacePath, requestId: op };

function fixture(readThreadPermission?: () => Promise<"auto-review">) {
  const decideCommandApproval = vi.fn();
  const submitMessage = vi.fn();
  const catalog = { activeThreadId: threadId, threads: [{ id: threadId, title: "Chat" }] };
  const bridge = chatBridge(
    {
      getProjectThreads: async () => catalog,
      submitMessage,
      decideCommandApproval,
      readThreadPermission,
    },
    { savedPaths: () => [workspacePath], projectThreads: () => catalog },
    vi.fn(),
  );
  return { bridge, submitMessage, decideCommandApproval };
}

async function start(service?: ReturnType<typeof createDiagnostics>) {
  const { bridge, submitMessage } = fixture();
  const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
  const [{ id: route }] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const send = { action: "send", route, op, text: "Hello" };
  const facts = { origin: "mobile" as const };
  let replay = async () => bridge.dispatch(send);
  if (service) {
    const read = service.readExecutionObserver;
    submitMessage.mockImplementation((input: SubmitMessage) => {
      emitExecutionObservation(
        read,
        facts,
        "submitted",
        undefined,
        undefined,
        takeMobileExecutionTrace(input),
      );
    });
    const auth = "f".repeat(64);
    let fetch!: (request: Request) => Promise<Response>;
    vi.stubGlobal("Bun", {
      serve(options: { fetch: typeof fetch }) {
        fetch = options.fetch;
      },
    });
    listenChatBridge(auth, bridge, undefined, undefined, read);
    const post = () =>
      fetch(
        new Request("http://localhost/chat", {
          method: "POST",
          headers: { authorization: `Bearer ${auth}` },
          body: JSON.stringify(send),
        }),
      );
    expect((await post()).status).toBe(200);
    replay = async () => {
      const response = await post();
      expect(response.headers.get("x-codexbun-replayed")).toBe("1");
      return response.json();
    };
    emitExecutionObservation(read, facts, "accepted");
  } else await bridge.dispatch(send);
  bridge.observe({ ...source, event: { type: "turn", ...turn } });
  return {
    bridge,
    route,
    replay,
    submitMessage,
    disconnect(this: void) {
      bridge.observe({ ...source, event: { type: "error", message: "Disconnected" } });
      emitExecutionObservation(
        service?.readExecutionObserver,
        facts,
        "terminal",
        undefined,
        "unknown",
      );
    },
    progress: () => bridge.dispatch({ action: "progress", route, op }),
  };
}

it.each(["enabled", "revoked"])(
  "reconciles a disconnected turn once without another send or read (diagnostics %s)",
  async (mode) => {
    const folder = await mkdtemp(
      join(process.env.CODEXBUN_DIAGNOSTICS_TEST_OUTPUT ?? tmpdir(), "diagnostics-mobile-"),
    );
    const service = createDiagnostics();
    service.setEnabled(true);
    const final = Promise.withResolvers<"completed">();
    const read = vi
      .spyOn(threads, "readProjectTurnOutcome")
      .mockResolvedValueOnce("running")
      .mockReturnValueOnce(final.promise);
    const { bridge, route, progress, replay, submitMessage, disconnect } = await start(service);
    try {
      bridge.observe({
        ...source,
        event: { type: "message", ...turn, itemId: "partial", text: "So far" },
      });
      disconnect();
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
      const poll = progress();
      const duplicate = progress();
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      if (mode === "revoked") {
        service.setEnabled(false);
        service.setEnabled(true);
      }
      final.resolve("completed");
      const result = await poll;
      expect(result).toMatchObject({ status: "completed", reply: "So far", turnAccepted: true });
      expect(await duplicate).toEqual(result);
      expect(await progress()).toEqual(result);
      expect(await replay()).toEqual(result);
      expect(read).toHaveBeenCalledTimes(2);
      expect(submitMessage).toHaveBeenCalledOnce();

      const target = join(folder, "mobile.zip");
      await expect(service.export({}, target, { includeDetails: true })).resolves.toEqual({
        status: "exported",
      });
      const zip = unzipSync(await readFile(target));
      const text = (file: string) => new TextDecoder().decode(zip[file]);
      const rows = (file: string) =>
        text(file)
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((row) => JSON.parse(row));
      const spans = rows("spans.jsonl");
      const metrics = rows("metrics.jsonl");
      const metric = (name: string) => metrics.find((row) => row.metric === name);
      if (mode === "enabled") {
        const trace = spans[0].trace;
        expect(trace).toBeTruthy();
        expect(spans.map(({ kind, outcome, trace: id }) => [kind, outcome, id])).toEqual([
          ["submitted", undefined, trace],
          ["delivery", "success", trace],
          ["accepted", undefined, trace],
          ["terminal", "unknown", trace],
          ["reconciled", "completed", trace],
        ]);
        expect(metric("logical_submissions")).toMatchObject({
          count: 1,
          accepted: 1,
          recovered: 1,
        });
        expect(metric("turn_fault_rate")).toMatchObject({
          unresolved: 0,
          numerator: 0,
          denominator: 1,
        });
      } else {
        expect(spans).toEqual([]);
        expect(metric("logical_submissions")).toMatchObject({
          count: 0,
          accepted: 0,
          recovered: 0,
        });
      }
      expect(text("spans.jsonl")).not.toContain(op);
      expect(text("spans.jsonl")).not.toContain(threadId);
      expect(text("spans.jsonl")).not.toContain("So far");
    } finally {
      final.resolve("completed");
      await bridge.close();
      read.mockRestore();
      vi.unstubAllGlobals();
      await rm(folder, { recursive: true, force: true });
    }
  },
);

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
    await bridge.close();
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
        if (race === "shutdown") await bridge.close();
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
      await bridge.close();
    }
  },
);

it("does not submit a late permission result or accept new dispatches after shutdown", async () => {
  const permission = Promise.withResolvers<"auto-review">();
  const check = vi.fn(() => permission.promise);
  const { bridge, submitMessage } = fixture(check);
  const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
  const [thread] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const pending = bridge.dispatch({
    action: "send",
    route: thread.id,
    op,
    text: "Hello",
    options: { followSessionPermission: true, permissionMode: "auto-review" },
  });
  expect(check).toHaveBeenCalledOnce();
  await bridge.close();
  permission.resolve("auto-review");
  await expect(pending).rejects.toThrow();
  await expect(bridge.dispatch({ action: "projects" })).rejects.toThrow();
  expect(submitMessage).not.toHaveBeenCalled();
});
