import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createHistoryConnections } from "@host/codex/client/historyConnections.ts";
import { LostTurnReceipt } from "@host/codex/turns/turnReconciliation.ts";
import { terminalConflict } from "@host/orchestration/execution/mobileReplay.ts";
import { readExecutionRecord } from "@host/orchestration/execution/executionRecord.ts";
import { createWorkspaceRuntime } from "@host/workspace/lanes/runtime.ts";
import { createWorkspaceNavigation } from "@host/workspace/lanes/workspaceNavigation.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createMainChatExecution } from "@host/workspace/turns/mainChatExecution.ts";
import { createTurnCommands } from "@host/workspace/turns/turnCommands.ts";
import {
  CONTINUE_PROMPT,
  type DesktopConversationEvent,
  type RecoveryStatus,
} from "@shared/conversation/conversation.ts";

import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "12345678-1234-1234-1234-123456789abc";
const firstTurnId = "original-turn";
const nextTurnId = "queued-turn";

async function fifoFixture(
  onFirstAck?: (queue: () => void) => void,
  lostAfterSend?: RecoveryStatus,
  pagedScope?: "project" | "projectless",
) {
  const projectless = pagedScope === "projectless";
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-execution-fifo-")));
  const workspacePath = join(root, "project");
  mkdirSync(workspacePath);
  const messages: DesktopConversationEvent[] = [];
  const onEvent = vi.fn();
  const store = createThreadStore(join(root, "registry"));
  const scratchBase = projectless ? join(root, "scratch") : undefined;
  const historyConnections = pagedScope ? createHistoryConnections() : undefined;
  const lane = createWorkspaceRuntime(
    async () => [workspacePath],
    { onEvent, historyConnections },
    (message) => {
      messages.push(message);
      if (message.event.type === "turn" && message.event.turnId === firstTurnId)
        onFirstAck?.(queue);
    },
    store,
    scratchBase,
  );
  if (lostAfterSend) {
    const connect = lane.connect;
    lane.connect = async (...args) => {
      const conversation = await connect(...args);
      const send = conversation.sendMessage;
      conversation.sendMessage = async (...args) => {
        await send(...args);
        throw new LostTurnReceipt(lostAfterSend);
      };
      return conversation;
    };
  }
  const commands = createTurnCommands(lane, createMainChatExecution(lane));
  const route = { workspacePath, requestId: "original" };
  const starts: ReturnType<typeof Promise.withResolvers<Packet["result"]>>[] = [];
  let server: Parameters<typeof openAppServer>[0];
  type HistoryStatus = "completed" | "failed" | "interrupted" | undefined;
  let history: { status: HistoryStatus } | undefined;
  let readingCursor = false;
  let earlierBarrier: ReturnType<typeof pauseEarlier> | undefined;
  function pauseEarlier() {
    const barrier = {
      entered: Promise.withResolvers<void>(),
      resume: Promise.withResolvers<void>(),
    };
    earlierBarrier = barrier;
    return barrier;
  }
  function recoveryHistory(status: HistoryStatus, cwd: string, id = firstTurnId) {
    const receipt = readOnlyReceipt(threadId, cwd);
    return {
      ...receipt,
      thread: {
        ...receipt.thread,
        ephemeral: false,
        archived: false,
        status: { type: "notLoaded" },
        source: "cli",
        turns: [
          {
            id,
            ...(status === undefined ? {} : { status, durationMs: 10 }),
            itemsView: "full",
            error: null,
            items: [
              {
                id: "original-prompt",
                type: "userMessage",
                content: [{ type: "text", text: "first", text_elements: [] }],
              },
            ],
          },
        ],
      },
    };
  }
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    if (options.conversation) server = options;
    return {
      async request(method, params) {
        const cwd = options.workspace;
        if (method === "thread/start") {
          const receipt = readOnlyReceipt(threadId, cwd);
          return projectless
            ? { ...receipt, thread: { ...receipt.thread, ephemeral: false } }
            : receipt;
        }
        if (pagedScope && (readingCursor || history)) {
          const receipt = readingCursor
            ? recoveryHistory("completed", cwd, nextTurnId)
            : recoveryHistory(history?.status, cwd);
          if (method === "thread/list") return { data: [receipt.thread], nextCursor: null };
          if (method === "thread/turns/list") {
            expect(params).toMatchObject({ threadId });
            if (params && "cursor" in params) {
              expect(params.cursor).toBe("older");
              const barrier = earlierBarrier;
              if (barrier) {
                earlierBarrier = undefined;
                barrier.entered.resolve();
                await barrier.resume.promise;
              }
            }
            return { data: receipt.thread.turns, nextCursor: readingCursor ? "older" : null };
          }
          if (
            method === "thread/read" &&
            params &&
            "includeTurns" in params &&
            !params.includeTurns
          )
            return { thread: { ...receipt.thread, turns: [] } };
        }
        if (history && (method === "thread/read" || method === "thread/resume"))
          return recoveryHistory(history.status, cwd);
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
      await historyConnections?.close();
    } finally {
      vi.resetAllMocks();
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  }
  const navigation = createWorkspaceNavigation(lane);
  try {
    if (projectless) route.workspacePath = (await navigation.startLocalChat()).path;
    else await navigation.selectWorkspace();
    await navigation.getConversationHistory(route);
    commands.submitMessage({
      ...route,
      text: "first",
      ...(projectless && { permissionMode: "read-only" }),
    });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
  } catch (error) {
    await close();
    throw error;
  }
  return {
    original: lane.state.active!,
    onEvent,
    lane,
    route,
    commands,
    messages,
    starts,
    queue,
    close,
    recoveryInputs() {
      const turn = { id: firstTurnId, status: "inProgress", items: [] };
      server.onNotification({ method: "turn/started", params: { threadId, turn } });
      server.onNotification({
        method: "rawResponseItem/completed",
        params: {
          threadId,
          turnId: firstTurnId,
          item: { type: "message", role: "user", content: [{ type: "input_text", text: "first" }] },
        },
      });
    },
    refresh(status: HistoryStatus) {
      history = { status };
      return navigation.getConversationHistory(route);
    },
    async readEarlierCursor() {
      // Another read-only view of the same saved chat can load history
      // without releasing the first lane's live conversation.
      const reader = createWorkspaceRuntime(
        async () => [workspacePath],
        { onEvent() {}, historyConnections },
        undefined,
        store,
        scratchBase,
      );
      readingCursor = true;
      try {
        const view = createWorkspaceNavigation(reader);
        const selected = projectless
          ? await view.startLocalChat({ threadId })
          : await view.selectWorkspace();
        const [head] = await view.getConversationHistory({ workspacePath: selected!.path });
        expect(head).toMatchObject({ turnId: nextTurnId, historyBefore: expect.any(String) });
        return head.historyBefore!;
      } finally {
        readingCursor = false;
        await reader.close();
      }
    },
    pauseEarlier,
    readEarlier(before: string, status: HistoryStatus, requestedThreadId = threadId) {
      history = { status };
      return navigation.getConversationSnapshot({
        workspacePath: route.workspacePath,
        earlier: { threadId: requestedThreadId, before, limit: 3 },
      });
    },
    disconnect() {
      server.onDisconnect(new Error("App Server disconnected"));
    },
    terminal(id: string, status: string, durationMs?: number) {
      const turn = { id, status, durationMs, items: [] };
      server.onNotification({ method: "turn/completed", params: { threadId, turn } });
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

test.each(["completed", "failed", undefined] as const)(
  "checks whether Continue can dispatch after history reports %s and then interrupted",
  async (status) => {
    const fixture = await fifoFixture();
    try {
      await fixture.acknowledge(0, firstTurnId);
      fixture.recoveryInputs();
      fixture.terminal(firstTurnId, "interrupted", 10);
      await fixture.idle();
      expect(fixture.lane.state.latestTurn?.recovery?.isInertInterrupted(firstTurnId)).toBe(true);

      await fixture.refresh(status);
      await fixture.refresh("interrupted");
      const submit = () =>
        fixture.commands.submitMessage({
          ...fixture.route,
          requestId: "continue",
          expectedThreadId: threadId,
          continueFromTurnId: firstTurnId,
          text: CONTINUE_PROMPT,
        });
      if (fixture.lane.state.latestTurn?.interrupted) {
        submit();
        await vi.waitFor(() => expect(fixture.starts).toHaveLength(2));
        await fixture.acknowledge(1, nextTurnId);
        fixture.terminal(nextTurnId, "completed", 10);
        await fixture.idle();
      } else {
        expect(submit).toThrow("只能继续当前会话最近一次中断的回合。");
      }
      expect(fixture.starts).toHaveLength(status === undefined ? 2 : 1);
      if (status !== undefined) {
        expect(fixture.lane.state.latestTurn).toMatchObject({
          turnId: firstTurnId,
          interrupted: false,
          terminalConflict: true,
        });
        expect(fixture.lane.state.latestTurn?.recovery).toBeUndefined();
      }
    } finally {
      await fixture.close();
    }
  },
);

test("projectless head refresh revokes, rather than merely hides, a conflicting live proof", async () => {
  const fixture = await fifoFixture(undefined, undefined, "projectless");
  try {
    await fixture.acknowledge(0, firstTurnId);
    fixture.recoveryInputs();
    fixture.terminal(firstTurnId, "interrupted", 10);
    await fixture.idle();
    expect(fixture.lane.state.latestTurn?.recovery?.isInertInterrupted(firstTurnId)).toBe(true);

    expect(await fixture.refresh("completed")).toMatchObject([
      { threadId, turnId: firstTurnId, status: "unknown" },
    ]);
    await fixture.refresh("interrupted");
    expect(() =>
      fixture.commands.submitMessage({
        ...fixture.route,
        requestId: "continue",
        permissionMode: "read-only",
        expectedThreadId: threadId,
        continueFromTurnId: firstTurnId,
        text: CONTINUE_PROMPT,
      }),
    ).toThrow("只能继续当前会话最近一次中断的回合。");
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.lane.state.latestTurn).toMatchObject({
      turnId: firstTurnId,
      interrupted: false,
      terminalConflict: true,
    });
    expect(fixture.lane.state.latestTurn?.recovery).toBeUndefined();
  } finally {
    await fixture.close();
  }
});

test.each([
  ["projectless", "completed"],
  ["projectless", undefined],
  ["project", "completed"],
  ["project", undefined],
] as const)(
  "checks %s Continue after an owned earlier page reports %s and then interrupted",
  async (scope, status) => {
    const fixture = await fifoFixture(undefined, undefined, scope);
    try {
      await fixture.acknowledge(0, firstTurnId);
      fixture.recoveryInputs();
      fixture.terminal(firstTurnId, "interrupted", 10);
      await fixture.idle();
      expect(fixture.lane.state.latestTurn?.recovery?.isInertInterrupted(firstTurnId)).toBe(true);
      const before = await fixture.readEarlierCursor();
      await expect(
        fixture.readEarlier(before, "completed", "12345678-1234-1234-1234-123456789abd"),
      ).rejects.toThrow("Workspace selection has changed");
      expect(fixture.lane.state.latestTurn?.recovery?.isInertInterrupted(firstTurnId)).toBe(true);
      expect(await fixture.readEarlier(before, status)).toMatchObject([
        { threadId, turnId: firstTurnId, status: "unknown" },
      ]);
      await fixture.readEarlier(before, "interrupted");
      const submit = () =>
        fixture.commands.submitMessage({
          ...fixture.route,
          requestId: "continue",
          permissionMode: "read-only",
          expectedThreadId: threadId,
          continueFromTurnId: firstTurnId,
          text: CONTINUE_PROMPT,
        });
      if (fixture.lane.state.latestTurn?.interrupted) {
        submit();
        await vi.waitFor(() => expect(fixture.starts).toHaveLength(2));
        await fixture.acknowledge(1, nextTurnId);
        fixture.terminal(nextTurnId, "completed", 10);
        await fixture.idle();
      } else {
        expect(submit).toThrow("只能继续当前会话最近一次中断的回合。");
      }
      expect(fixture.starts).toHaveLength(status === undefined ? 2 : 1);
    } finally {
      await fixture.close();
    }
  },
);

test.each(["head refresh", "replacement live proof"] as const)(
  "reconciles an earlier contradiction that returns after a %s",
  async (duringRead) => {
    const fixture = await fifoFixture(undefined, undefined, "project");
    const barrier = fixture.pauseEarlier();
    let earlier: ReturnType<typeof fixture.readEarlier> | undefined;
    try {
      await fixture.acknowledge(0, firstTurnId);
      fixture.recoveryInputs();
      fixture.terminal(firstTurnId, "interrupted", 10);
      await fixture.idle();
      const original = fixture.lane.state.latestTurn!;
      expect(original.recovery?.isInertInterrupted(firstTurnId)).toBe(true);
      const before = await fixture.readEarlierCursor();
      earlier = fixture.readEarlier(before, "completed");
      await barrier.entered.promise;

      if (duringRead === "head refresh") {
        expect(await fixture.refresh("interrupted")).toMatchObject([
          { threadId, turnId: firstTurnId, status: "interrupted" },
        ]);
        expect(fixture.lane.state.latestTurn?.recovery).toBe(original.recovery);
      } else {
        // Simulate an engine reusing the ID: only the live proof distinguishes the two owners.
        fixture.commands.submitMessage({ ...fixture.route, requestId: "replacement", text: "new" });
        await vi.waitFor(() => expect(fixture.starts).toHaveLength(2));
        await fixture.acknowledge(1, firstTurnId);
        await vi.waitFor(() => expect(fixture.lane.state.latestTurn).not.toBe(original));
        fixture.recoveryInputs();
        fixture.terminal(firstTurnId, "interrupted", 10);
        await fixture.idle();
        expect(fixture.lane.state.latestTurn?.recovery).not.toBe(original.recovery);
      }
      const current = fixture.lane.state.latestTurn!;
      const currentRecovery = current.recovery;
      expect(current).not.toBe(original);
      expect(current.recovery?.isInertInterrupted(firstTurnId)).toBe(true);
      barrier.resume.resolve();
      expect(await earlier).toMatchObject([{ threadId, turnId: firstTurnId, status: "unknown" }]);

      if (duringRead === "replacement live proof") {
        expect(fixture.lane.state.latestTurn).toBe(current);
        expect(current.interrupted).toBe(true);
        expect(current.terminalConflict).toBeUndefined();
        expect(current.recovery).toBe(currentRecovery);
        expect(fixture.starts).toHaveLength(2);
        return;
      }

      const submit = () =>
        fixture.commands.submitMessage({
          ...fixture.route,
          requestId: "continue",
          expectedThreadId: threadId,
          continueFromTurnId: firstTurnId,
          text: CONTINUE_PROMPT,
        });
      if (fixture.lane.state.latestTurn?.interrupted) {
        submit();
        await vi.waitFor(() => expect(fixture.starts).toHaveLength(2));
        await fixture.acknowledge(1, nextTurnId);
        fixture.terminal(nextTurnId, "completed", 10);
        await fixture.idle();
      } else {
        expect(submit).toThrow("只能继续当前会话最近一次中断的回合。");
      }
      expect(fixture.starts).toHaveLength(1);
      expect(current).toMatchObject({ interrupted: false, terminalConflict: true });
      expect(current.recovery).toBeUndefined();
    } finally {
      barrier.resume.resolve();
      await earlier?.catch(() => {});
      await fixture.close();
    }
  },
);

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
      ).toEqual([]);
      expect(fixture.onEvent.mock.calls.map(([event]) => event.type)).not.toContain(first);
      expect(fixture.messages.filter(({ event }) => event.type === "error")).toMatchObject([
        { requestId: "original", event: { type: "error", recoveryStatus: "unknown" } },
      ]);
      const error = fixture.messages.find(({ event }) => event.type === "error")!.event;
      expect(terminalConflict in error).toBe(true);
      expect(fixture.original.recovery).toBeUndefined();
      expect(fixture.lane.state.latestTurn?.recovery).toBeUndefined();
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

test.each(["completed", "running"] as const)(
  "does not report an unbound lost start as %s",
  async (observed) => {
    const fixture = await fifoFixture();
    try {
      fixture.starts[0].reject(new LostTurnReceipt(observed));
      await fixture.idle();
      expect(fixture.starts).toHaveLength(1);
      expect(fixture.original.turnId).toBeUndefined();
      expect(fixture.original.recoveredTerminal).toBeUndefined();
      expect(fixture.messages.filter(({ event }) => event.type === "error")).toMatchObject([
        { event: { recoveryStatus: "unknown" } },
      ]);
    } finally {
      await fixture.close();
    }
  },
);

test.each([
  ["interrupted", "completed"],
  ["completed", "interrupted"],
  ["completed", "completed"],
] as const)("reconciles owned %s with a lost receipt reporting %s", async (live, observed) => {
  const fixture = await fifoFixture(undefined, observed);
  try {
    await fixture.acknowledge(0, firstTurnId);
    fixture.queue();
    fixture.terminal(firstTurnId, live, 15);
    await fixture.idle();
    const conflict = live !== observed;
    const error = fixture.messages.find(({ event }) => event.type === "error")!.event;
    expect(error).toMatchObject({ recoveryStatus: conflict ? "unknown" : observed });
    expect(terminalConflict in error).toBe(conflict);
    expect(fixture.starts).toHaveLength(1);
    expect(fixture.messages.some(({ event }) => event.type === "queuedMessageStarting")).toBe(
      false,
    );
    if (conflict) {
      expect(fixture.original.terminal).toBe("conflict");
      expect(fixture.original.durationMs).toBeUndefined();
      expect(fixture.lane.state.latestTurn).toMatchObject({
        interrupted: false,
        terminalConflict: true,
      });
      expect(fixture.lane.state.latestTurn?.recovery).toBeUndefined();
      expect(() =>
        fixture.commands.submitMessage({
          ...fixture.route,
          requestId: "continue",
          expectedThreadId: threadId,
          continueFromTurnId: firstTurnId,
          text: CONTINUE_PROMPT,
        }),
      ).toThrow("只能继续当前会话最近一次中断的回合。");
    }
  } finally {
    await fixture.close();
  }
});
