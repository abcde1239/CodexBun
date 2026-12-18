import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import type { DesktopConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "12345678-1234-1234-1234-123456789abc";
const turnId = "turn-current";
const requestId = "initial-send";
const queuedRequestId = "queued-follow-up";
const disconnectReason = new Error("App Server pipe closed");
const cleanup: (() => void | Promise<void>)[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

afterEach(async () => {
  try {
    for (const dispose of cleanup.splice(0).reverse()) await dispose();
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  }
});

function savedTurn(id: string, status: string, withTiming = status !== "inProgress") {
  return { id, status, itemsView: "full", items: [], ...(withTiming ? { durationMs: 1200 } : {}) };
}

async function setup({ fakeStartupClock = false } = {}) {
  vi.stubEnv("CODEXBUN_NATIVE_MEMORY", undefined);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-transport-recovery-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const workspacePath = join(root, "project");
  const otherWorkspace = join(root, "other-project");
  mkdirSync(workspacePath);
  mkdirSync(otherWorkspace);
  const route = { workspacePath, requestId };
  const events: DesktopConversationEvent[] = [];
  const host = createWindowWorkspace(
    async () => [workspacePath],
    { onEvent: () => {} },
    (notice) => events.push(notice),
    createThreadStore(join(root, "index")),
    join(root, "scratch"),
  );
  cleanup.push(() => host.close());

  const ack = deferred<Packet["result"]>();
  const startSeen = deferred<void>();
  let history: () => Packet["result"] | Promise<Packet["result"]> = () => {
    throw new Error("Unexpected recovery history read");
  };
  const connections: ReturnType<typeof connect>[] = [];
  const calls: { connection: number; method: string; params: object }[] = [];

  function connect(options: Parameters<typeof openAppServer>[0], connection: number) {
    let stopped: Error | undefined;
    let page: unknown[] = [];
    const stop = (reason: Error) => {
      if (stopped) return false;
      stopped = reason;
      if (connection === 0 && calls.some(({ method }) => method === "turn/start"))
        ack.reject(reason);
      return true;
    };
    return {
      options,
      request: async (method: string, params: object) => {
        calls.push({ connection, method, params });
        if (stopped) throw stopped;
        if (connection === 0 && method === "thread/start")
          return readOnlyReceipt(threadId, workspacePath);
        if (connection === 0 && method === "turn/start") {
          startSeen.resolve();
          return ack.promise;
        }
        if (method === "thread/list")
          return {
            data: [{ id: threadId, cwd: workspacePath, source: "cli", ephemeral: false }],
            nextCursor: null,
          };
        if (method === "thread/read") {
          const result = await history();
          const thread = result?.thread;
          page = Array.isArray(thread?.turns) ? [...thread.turns].reverse() : [];
          return { thread: thread && { ...thread, turns: [] } };
        }
        if (method === "thread/turns/list") return { data: page, nextCursor: null };
        throw new Error(`Unexpected App Server request: ${method}`);
      },
      close: vi.fn(async () => {
        stop(new Error("App Server closed locally"));
      }),
      drop() {
        // App Server rejects pending requests, then synchronously signals unexpected loss.
        if (stop(disconnectReason)) options.onDisconnect(disconnectReason);
      },
    };
  }

  vi.mocked(openAppServer).mockImplementation(async (options) => {
    const connection = connect(options, connections.length);
    connections.push(connection);
    return connection;
  });
  await host.selectWorkspace();
  await host.getConversationHistory({ workspacePath });
  if (fakeStartupClock) vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host.submitMessage({ ...route, expectedThreadId: null, text: "first submitted message" });
  await startSeen.promise;
  const live = connections[0];

  return {
    host,
    route,
    otherWorkspace,
    events,
    live,
    calls,
    connections,
    rejectStart: ack.reject,
    async acknowledge() {
      ack.resolve({ turn: { id: turnId } });
      await vi.waitFor(() =>
        expect(events).toContainEqual({ ...route, event: { type: "turn", threadId, turnId } }),
      );
    },
    queueFollowUp() {
      expect(
        host.queueMessage({ ...route, threadId, turnId, queuedRequestId, text: "follow-up" }),
      ).toEqual({ queuedRequestId });
    },
    snapshot(turns: ReturnType<typeof savedTurn>[], scope?: Partial<{ id: string; cwd: string }>) {
      const status = turns.some(({ status }) => status === "inProgress")
        ? { type: "active", activeFlags: [] }
        : { type: "idle" };
      return {
        thread: {
          id: threadId,
          cwd: workspacePath,
          ephemeral: false,
          archived: false,
          status,
          turns,
          ...scope,
        },
      };
    },
    setHistory(read: typeof history) {
      history = read;
    },
    async waitForIdle() {
      await vi.waitFor(() => expect(host.concurrency.state().busy).toBe(false));
    },
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

function expectRecovery(fixture: Harness, recoveryStatus: string) {
  expect(fixture.events.filter(({ event }) => event.type === "error")).toEqual([
    {
      ...fixture.route,
      event: { type: "error", recoveryStatus, message: expect.stringMatching(/\S/) },
    },
  ]);
  // A recovered status is not a live terminal event and cannot authorize auto-dispatch.
  const eventTypes = fixture.events.map(({ event }) => event.type);
  for (const type of ["queuedMessageStarting", "completed", "interrupted"])
    expect(eventTypes).not.toContain(type);
}

function expectScopedRead(fixture: Harness, page = true) {
  expect(fixture.calls.map(({ method }) => method)).toEqual([
    "thread/start",
    "turn/start",
    "thread/list",
    "thread/read",
    ...(page ? ["thread/turns/list", "thread/list"] : []),
  ]);
  for (const call of fixture.calls.filter((c) => c.method === "thread/list"))
    expect(call.params).toMatchObject({
      includedThreadIds: [threadId],
      currentAccountOnly: true,
      archived: false,
    });
  if (page)
    expect(fixture.calls[4].params).toMatchObject({
      threadId,
      limit: 4,
      sortDirection: "desc",
      itemsView: "full",
    });
  const read = fixture.calls[3];
  expect(read.connection).not.toBe(0);
  expect(read.params).toEqual({ threadId, includeTurns: false });
  expect(fixture.connections[read.connection].options.workspace).toBe(fixture.route.workspacePath);
}

test.each([
  ["completed", "completed"],
  ["interrupted", "interrupted"],
  ["failed", "failed"],
  ["inProgress", "running"],
])(
  "reports exact acknowledged turn status %s as %s without replay",
  async (status, recoveryStatus) => {
    const fixture = await setup();
    await fixture.acknowledge();
    fixture.queueFollowUp();
    fixture.setHistory(() =>
      fixture.snapshot([
        savedTurn("older-turn", "completed"),
        savedTurn(turnId, status),
        // Terminal results may belong to a non-tail turn; live evidence of running
        // instead requires the active thread and the acknowledged tail turn.
        ...(status === "inProgress"
          ? []
          : [savedTurn("later-unrelated-turn", status === "failed" ? "completed" : "failed")]),
      ]),
    );

    fixture.live.drop();
    await fixture.waitForIdle();

    expectScopedRead(fixture);
    expectRecovery(fixture, recoveryStatus);
    expect(
      fixture.host.listRecoveredQueue({ workspacePath: fixture.route.workspacePath, threadId }),
    ).toEqual([expect.objectContaining({ id: queuedRequestId, text: "follow-up" })]);
  },
);

test.each([
  "absent turn",
  "wrong thread",
  "wrong workspace",
  "unavailable history",
  "in-progress snapshot of an idle thread",
  "completed snapshot without terminal timing",
] as const)("reports unknown instead of trusting %s", async (scenario) => {
  const fixture = await setup();
  await fixture.acknowledge();
  fixture.setHistory(() => {
    if (scenario === "unavailable history") throw new Error("History read failed");
    // Legacy rolls can look completed without recording that the turn actually ended.
    if (scenario === "completed snapshot without terminal timing")
      return fixture.snapshot([savedTurn(turnId, "completed", false)]);
    if (scenario === "in-progress snapshot of an idle thread") {
      const { thread } = fixture.snapshot([savedTurn(turnId, "inProgress")]);
      return { thread: { ...thread, status: { type: "idle" } } };
    }
    if (scenario === "absent turn") return fixture.snapshot([savedTurn("later-turn", "completed")]);
    return fixture.snapshot(
      [savedTurn(turnId, "completed")],
      scenario === "wrong thread"
        ? { id: "abcdefab-1234-1234-1234-123456789abc" }
        : { cwd: fixture.otherWorkspace },
    );
  });

  fixture.live.drop();
  await fixture.waitForIdle();

  expectScopedRead(
    fixture,
    !["wrong thread", "wrong workspace", "unavailable history"].includes(scenario),
  );
  expectRecovery(fixture, "unknown");
});

test("a turn notification cannot substitute for a lost turn/start ACK or authorize a history guess", async () => {
  const fixture = await setup();
  fixture.setHistory(() => fixture.snapshot([savedTurn(turnId, "completed")]));
  fixture.live.options.onNotification({
    method: "turn/started",
    params: { threadId, turn: { id: turnId, status: "inProgress" } },
  });
  fixture.live.drop();
  await fixture.waitForIdle();

  expectRecovery(fixture, "unknown");
  expect(fixture.calls.map(({ method }) => method)).toEqual(["thread/start", "turn/start"]);
  expect(fixture.events.some(({ event }) => event.type === "turn")).toBe(false);
});

test("an open pipe without a turn/start ACK reports unknown at 30 seconds without inferring a turn ID", async () => {
  const fixture = await setup({ fakeStartupClock: true });
  const decoy = "turn-from-notification-only";
  fixture.setHistory(() => fixture.snapshot([savedTurn(decoy, "completed")]));

  await vi.advanceTimersByTimeAsync(20_000);
  fixture.live.options.onNotification({
    method: "turn/started",
    params: { threadId, turn: { id: decoy, status: "inProgress" } },
  });
  await vi.advanceTimersByTimeAsync(9_999);

  expect(fixture.host.concurrency.state().busy).toBe(true);
  expect(fixture.live.close).not.toHaveBeenCalled();
  expect(fixture.events.map(({ event }) => event.type)).toEqual(["thread"]);

  // Leave the mock ACK pending and the pipe open: only the watchdog can end this send.
  await vi.advanceTimersByTimeAsync(1);

  expectRecovery(fixture, "unknown");
  expect(fixture.host.concurrency.state().busy).toBe(false);
  expect(fixture.calls.map(({ method }) => method)).toEqual(["thread/start", "turn/start"]);
  expect(fixture.events.map(({ event }) => event.type)).toEqual(["thread", "error"]);
});

test("a malformed terminal for the acknowledged ID checks history without attributing the tail or draining", async () => {
  const fixture = await setup();
  await fixture.acknowledge();
  fixture.queueFollowUp();
  fixture.setHistory(() =>
    fixture.snapshot([savedTurn(turnId, "completed"), savedTurn("unrelated-tail", "failed")]),
  );
  fixture.live.options.onNotification({
    method: "turn/completed",
    params: { threadId, turn: { id: turnId, status: "malformed-terminal-status" } },
  });
  await fixture.waitForIdle();

  expectScopedRead(fixture);
  expectRecovery(fixture, "completed");
  expect(
    fixture.host.listRecoveredQueue({ workspacePath: fixture.route.workspacePath, threadId }),
  ).toEqual([expect.objectContaining({ id: queuedRequestId, text: "follow-up" })]);
});

test("closing with a pending ACK does not initiate a recovery read or replay", async () => {
  const fixture = await setup();
  await fixture.host.close();
  // A later loss signal cannot resurrect the closed submission.
  fixture.live.options.onDisconnect(disconnectReason);
  await setImmediate();

  expect(fixture.calls.map(({ method }) => method)).toEqual(["thread/start", "turn/start"]);
  expect(fixture.events.map(({ event }) => event.type)).toEqual(["thread"]);
});

test("closing during a recovery read discards even a late completed snapshot", async () => {
  const fixture = await setup();
  await fixture.acknowledge();
  fixture.queueFollowUp();
  const history = deferred<Packet["result"]>();
  fixture.setHistory(() => history.promise);
  fixture.live.drop();
  try {
    await vi.waitFor(() => expectScopedRead(fixture, false));
  } finally {
    const closing = fixture.host.close();
    history.resolve(fixture.snapshot([savedTurn(turnId, "completed")]));
    await closing;
  }
  const recovery = fixture.connections[fixture.calls[2].connection];
  await vi.waitFor(() => expect(recovery.close).toHaveBeenCalled());
  await setImmediate();

  expectScopedRead(fixture, false);
  expect(fixture.events.map(({ event }) => event.type)).toEqual(["thread", "turn"]);
});

test("engine turn/completed failure stays confirmed even if the connection then drops", async () => {
  const fixture = await setup();
  await fixture.acknowledge();
  fixture.queueFollowUp();
  fixture.live.options.onNotification({
    method: "turn/completed",
    params: {
      threadId,
      turn: { id: turnId, status: "failed", error: { message: "engine refused" } },
    },
  });
  fixture.live.drop();
  await fixture.waitForIdle();

  expect(fixture.events.filter(({ event }) => event.type === "error")).toEqual([
    {
      ...fixture.route,
      event: { type: "error", message: "engine refused", confirmedFailure: true },
    },
  ]);
  expect(fixture.calls.map(({ method }) => method)).toEqual(["thread/start", "turn/start"]);
});

test("a rejected turn/start on a connected transport is not classified as recovery", async () => {
  const fixture = await setup();
  fixture.rejectStart(new Error("start rejected"));
  await fixture.waitForIdle();

  expect(fixture.events.filter(({ event }) => event.type === "error")).toEqual([
    { ...fixture.route, event: { type: "error", message: "start rejected" } },
  ]);
  expect(fixture.calls.map(({ method }) => method)).toEqual(["thread/start", "turn/start"]);
});
