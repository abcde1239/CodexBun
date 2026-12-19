import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import type { ThreadTimeline } from "@codexbun/mobile-protocol/chats";
import type { RestoredTurn } from "@shared/conversation/conversation.ts";
import { chatBridge } from "@host/app/mobile/chatBridge.ts";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

test("mobile timeline displays an owning desktop lane's loaded timing without changing history authority", async () => {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-mobile-execution-")));
  const workspacePath = join(root, "project");
  mkdirSync(workspacePath);
  const threadId = "0198eb48-8953-7f24-9acc-000000000051";
  const turnId = "loaded-turn";
  const store = createThreadStore(join(root, "index"));
  let transport: Parameters<typeof openAppServer>[0] | undefined;
  const engineRequest = vi.fn(async (method: string) => {
    if (method === "thread/start") return readOnlyReceipt(threadId, workspacePath);
    if (method === "turn/start") return { turn: { id: turnId } };
    throw Error(`Unexpected engine request: ${method}`);
  });
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    transport = options;
    return { request: engineRequest, async close() {} };
  });
  const onEvent = vi.fn();
  const onFirstText = vi.fn();
  const host = createConcurrentWindowWorkspace(
    async () => [workspacePath],
    { onEvent, onFirstText },
    undefined,
    store,
  );
  const displayedTurn = (
    id: string,
    status: RestoredTurn["status"],
    durationMs?: number,
  ): RestoredTurn => ({
    threadId,
    turnId: id,
    status,
    durationMs,
    prompt: "question",
    events: [{ type: "message", threadId, turnId: id, itemId: "reply", text: id }],
  });
  const confirmed = displayedTurn(turnId, "completed");
  const read = vi.fn(async () => [displayedTurn("unrelated-turn", "completed"), confirmed]);
  const bridge = chatBridge(
    { ...host, getProjectThreads: async () => ({ threads: [{ id: threadId, title: "Project" }] }) },
    store,
    vi.fn(),
    undefined,
    read,
  );
  let run: Promise<void> | undefined;
  try {
    await host.selectWorkspace();
    await host.getConversationHistory({ workspacePath });
    run = host.sendMessage("question");
    void run.catch(() => {});
    await Promise.race([
      run.then(() => {
        throw Error("Turn finished without a receipt");
      }),
      vi.waitFor(() => expect(onEvent).toHaveBeenCalledWith({ type: "turn", threadId, turnId })),
    ]);
    transport!.onNotification({
      method: "item/agentMessage/delta",
      params: { threadId, turnId, itemId: "reply", delta: "answer" },
    });
    expect(onFirstText).toHaveBeenCalledExactlyOnceWith(threadId, turnId, expect.any(Number));
    transport!.onNotification({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed", durationMs: 17 } },
    });
    await run;

    const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
    const [route] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
      id: string;
    }[];
    const timeline = () =>
      bridge.dispatch({ action: "timeline", route: route.id }) as Promise<ThreadTimeline>;
    const page = await timeline();
    const replies = page.lines.filter((row) => row.role === "assistant");
    expect(replies).toMatchObject([
      { text: "unrelated-turn" },
      { text: turnId, work: { durationMs: 17 } },
    ]);
    expect(replies[0]).not.toHaveProperty("work");
    expect(JSON.stringify(page)).not.toMatch(
      /"(?:host|workspacePath|requestId|firstTextMs|references|recoveredTerminal)":/,
    );
    await expect(
      bridge.dispatch({
        action: "readLoadedExecution",
        route: route.id,
        op: threadId,
        text: turnId,
      }),
    ).rejects.toThrow();
    expect(confirmed.durationMs).toBeUndefined();
    read.mockResolvedValueOnce([displayedTurn(turnId, "unknown")]);
    expect((await timeline()).lines.at(-1)).not.toHaveProperty("work");
    read.mockResolvedValueOnce([displayedTurn(turnId, "completed", 5)]);
    expect((await timeline()).lines.at(-1)).toMatchObject({ work: { durationMs: 5 } });
    expect(read).toHaveBeenCalledTimes(3);
    expect(engineRequest.mock.calls).toEqual([
      ["thread/start", expect.anything()],
      ["turn/start", expect.anything()],
    ]);
  } finally {
    bridge.close();
    await host.close();
    await run?.catch(() => {});
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
