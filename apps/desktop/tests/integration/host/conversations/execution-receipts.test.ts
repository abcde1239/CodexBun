import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { readExecutionRecord } from "@host/orchestration/execution/executionRecord.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createWorkspaceNavigation } from "@host/workspace/lanes/workspaceNavigation.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createMainChatExecution } from "@host/workspace/turns/mainChatExecution.ts";
import { createTurnCommands } from "@host/workspace/turns/turnCommands.ts";
import {
  CONTINUE_PROMPT,
  type DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";

import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "12345678-1234-1234-1234-123456789abc";
const firstTurnId = "original-turn";
const nextTurnId = "queued-turn";

async function fifoFixture(onFirstAck?: (queue: () => void) => void) {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-execution-fifo-")));
  const workspacePath = join(root, "project");
  mkdirSync(workspacePath);
  const messages: DesktopConversationEvent[] = [];
  const lane = createWorkspaceRuntime(
    async () => [workspacePath],
    { onEvent() {} },
    (message) => {
      messages.push(message);
      if (message.event.type === "turn" && message.event.turnId === firstTurnId)
        onFirstAck?.(queue);
    },
    createThreadStore(join(root, "registry")),
  );
  const commands = createTurnCommands(lane, createMainChatExecution(lane));
  const route = { workspacePath, requestId: "original" };
  const starts: ReturnType<typeof Promise.withResolvers<Packet["result"]>>[] = [];
  let server: Parameters<typeof openAppServer>[0];
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    server = options;
    return {
      async request(method) {
        if (method === "thread/start") return readOnlyReceipt(threadId, workspacePath);
        if (method === "turn/start") {
          const ack = Promise.withResolvers<Packet["result"]>();
          starts.push(ack);
          return ack.promise;
        }
        throw new Error(`Unexpected App Server request: ${method}`);
      },
      async close() {},
    };
  });
  function queue() {
    expect(
      commands.queueMessage({
        ...route,
        threadId,
        turnId: firstTurnId,
        queuedRequestId: "queued",
        text: "follow-up",
      }),
    ).toEqual({ queuedRequestId: "queued" });
  }
  async function close() {
    try {
      await lane.close();
    } finally {
      vi.resetAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  }
  try {
    const navigation = createWorkspaceNavigation(lane);
    await navigation.selectWorkspace();
    await navigation.getConversationHistory({ workspacePath });
    commands.submitMessage({ ...route, text: "first" });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  } catch (error) {
    await close();
    throw error;
  }
  return {
    original: lane.state.active!,
    lane,
    route,
    commands,
    messages,
    starts,
    queue,
    close,
    disconnect() {
      server.onDisconnect(new Error("App Server disconnected"));
    },
    terminal(id: string, status: string, durationMs?: number) {
      server.onNotification({
        method: "turn/completed",
        params: { threadId, turn: { id, status, durationMs } },
      });
    },
    async acknowledge(index: number, id: string) {
      starts[index].resolve({ turn: { id } });
      await vi.waitFor(() =>
        expect(messages.some(({ event }) => event.type === "turn" && event.turnId === id)).toBe(
          true,
        ),
      );
    },
    async idle() {
      await vi.waitFor(() => expect(lane.state.active).toBeUndefined());
    },
  };
}

test.each([
  ["completed", "interrupted", false, false],
  ["interrupted", "completed", false, false],
  ["completed", "failed", false, false],
  ["completed", "failed", false, true],
  ["completed", "interrupted", true, false],
] as const)(
  "does not dispatch or continue after %s then %s (pre-ACK: %s, disconnect: %s)",
  async (first, second, early, disconnect) => {
    const fixture = await fifoFixture(early ? (queue) => queue() : undefined);
    try {
      if (!early) {
        await fixture.acknowledge(0, firstTurnId);
        fixture.queue();
      }
      fixture.terminal(firstTurnId, first, 10);
      fixture.terminal(firstTurnId, second, 20);
      fixture.terminal(firstTurnId, first, 30);
      if (early) await fixture.acknowledge(0, firstTurnId);
      if (disconnect) fixture.disconnect();
      await fixture.idle();
      expect(fixture.starts).toHaveLength(1);
      expect(
        fixture.messages
          .filter(({ event }) => event.type === "completed" || event.type === "interrupted")
          .map(({ event }) => event.type),
      ).toEqual([first]);
      expect(fixture.messages.some(({ event }) => event.type === "queuedMessageAbandoned")).toBe(
        true,
      );
      expect(readExecutionRecord(fixture.original)).toMatchObject({
        host: { origin: "desktop", unconfirmed: "conflict" },
        turn: { id: firstTurnId, durationMs: null },
      });
      expect(fixture.lane.state.latestTurn?.interrupted).toBe(false);
      expect(() =>
        fixture.commands.submitMessage({
          ...fixture.route,
          requestId: "continue",
          expectedThreadId: threadId,
          continueFromTurnId: firstTurnId,
          text: CONTINUE_PROMPT,
        }),
      ).toThrow("只能继续当前会话最近一次中断的回合。");
    } finally {
      await fixture.close();
    }
  },
);

test.each([
  [10, 10],
  [undefined, 20],
] as const)(
  "deduplicates completion (first duration %s) and prevents old receipts from altering the queued turn",
  async (firstDuration, expectedDuration) => {
    const fixture = await fifoFixture();
    try {
      await fixture.acknowledge(0, firstTurnId);
      fixture.queue();
      fixture.terminal(firstTurnId, "completed", firstDuration);
      fixture.terminal(firstTurnId, "completed", 20);
      await vi.waitFor(() => expect(fixture.starts).toHaveLength(2));
      fixture.terminal(firstTurnId, "failed", 900); // A stale receipt while the queued turn is pending.
      await fixture.acknowledge(1, nextTurnId);
      const next = fixture.lane.state.active!;
      fixture.terminal(firstTurnId, "interrupted", 999);
      fixture.terminal(nextTurnId, "completed", 41);
      await fixture.idle();
      expect(fixture.starts).toHaveLength(2);
      expect(
        fixture.messages.filter(({ event }) => event.type === "queuedMessageStarting"),
      ).toHaveLength(1);
      expect(
        fixture.messages
          .filter(({ event }) => event.type === "completed")
          .map(({ event }) => event),
      ).toEqual([
        {
          type: "completed",
          threadId,
          turnId: firstTurnId,
          ...(firstDuration === undefined ? {} : { durationMs: firstDuration }),
        },
        { type: "completed", threadId, turnId: nextTurnId, durationMs: 41 },
      ]);
      expect(readExecutionRecord(fixture.original)).toMatchObject({
        turn: { id: firstTurnId, status: "completed", durationMs: expectedDuration },
      });
      expect(readExecutionRecord(next)).toMatchObject({
        host: { requestId: "queued" },
        turn: { id: nextTurnId, status: "completed", durationMs: 41 },
      });
    } finally {
      await fixture.close();
    }
  },
);

test("preserves a first confirmed failure despite a subsequent completion", async () => {
  const fixture = await fifoFixture();
  try {
    await fixture.acknowledge(0, firstTurnId);
    fixture.queue();
    fixture.terminal(firstTurnId, "failed", 10);
    fixture.terminal(firstTurnId, "completed", 20);
    await fixture.idle();
    expect(fixture.starts).toHaveLength(1);
    expect(readExecutionRecord(fixture.original)).toMatchObject({
      turn: { status: "failed", durationMs: 10 },
    });
    expect(fixture.messages.filter(({ event }) => event.type === "error")).toMatchObject([
      { event: { confirmedFailure: true, durationMs: 10 } },
    ]);
    expect(
      fixture.messages.some(
        ({ event }) => event.type === "completed" || event.type === "queuedMessageStarting",
      ),
    ).toBe(false);
  } finally {
    await fixture.close();
  }
});

test("a revoked conversation cannot add supplemental evidence or dispatch its FIFO", async () => {
  const fixture = await fifoFixture();
  try {
    await fixture.acknowledge(0, firstTurnId);
    fixture.queue();
    fixture.terminal(firstTurnId, "completed", 10);
    fixture.lane.state.controller!.abort();
    fixture.terminal(firstTurnId, "failed", 20);
    await fixture.idle();
    expect(fixture.starts).toHaveLength(1);
    expect(readExecutionRecord(fixture.original)).toMatchObject({
      turn: { status: "completed", durationMs: 10 },
    });
    expect(fixture.messages.some(({ event }) => event.type === "queuedMessageStarting")).toBe(
      false,
    );
  } finally {
    await fixture.close();
  }
});
