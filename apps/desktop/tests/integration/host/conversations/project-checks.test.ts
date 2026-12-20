import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { chatReducer, initialChatState } from "@renderer/features/threads/state/chatState.ts";
import {
  loadedCheckChanges,
  readTurnCheck,
} from "@renderer/features/threads/state/threadChecks.ts";
import { MobileTranscript } from "@host/app/mobile/transcript.ts";
import { timelinePage } from "@host/app/mobile/historyTimeline.ts";
import { createProjectChecks } from "@host/workspace/checks/checkEvidence.ts";
import { readProjectCheckHistory } from "@host/workspace/checks/projectCheckHistory.ts";
import { projectCheckDefinitionFile } from "@host/workspace/checks/projectDefinitions.ts";
import type { ConversationEvent } from "@shared/conversation/conversation.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

test("App Server events retain a failed check, a rerun and later changes in the original desktop and phone rows", async () => {
  const workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-check-adapter-")));
  const threadId = "d135a882-50e8-4e22-87eb-ecaf8679d25a";
  const command = "vp test run tests/example.test.ts";
  const reportingCommand = "vp run check:report";
  const scope = ["tests/example.test.ts"];
  const stored: Array<{ id: string; status: string; items: object[] }> = [];
  let activeTurn: string;
  let callbacks: Parameters<typeof openAppServer>[0] | undefined;
  const request = vi.fn(async (method: string) => {
    if (method === "thread/start") return readOnlyReceipt(threadId, workspace);
    if (method === "turn/start") return { turn: { id: activeTurn } };
    if (method === "thread/read")
      return {
        thread: { id: threadId, cwd: workspace, ephemeral: false, archived: false, turns: stored },
      };
    throw new Error(`Unexpected ${method}`);
  });
  vi.mocked(openAppServer).mockImplementation(async (value) => {
    if (value.conversation) callbacks = value;
    return { request, close: vi.fn(async () => {}) };
  });
  const checks = createProjectChecks();
  const owner = new AbortController();
  const binary = join(workspace, "fixture.exe");
  const events: ConversationEvent[] = [];
  const host = createConcurrentWindowWorkspace(
    async () => [workspace],
    {
      binary,
      projectChecks: checks,
      onEvent: () => {},
    },
    ({ event }) => {
      if (
        event.type === "turn" ||
        event.type === "completed" ||
        event.type === "fileChange" ||
        event.type === "commandStarted" ||
        event.type === "commandCompleted"
      )
        events.push(event);
    },
  );
  try {
    writeFileSync(
      join(workspace, projectCheckDefinitionFile),
      JSON.stringify({
        version: 1,
        checks: [
          { id: "example", label: "Example test", command, scope },
          {
            id: "reporter",
            label: "Example report",
            command: reportingCommand,
            scope,
            report: "stdout-v1",
          },
        ],
      }),
    );
    await host.selectWorkspace();
    const fail = {
      id: "fail",
      type: "commandExecution",
      command,
      cwd: workspace,
      status: "failed",
      exitCode: 1,
      aggregatedOutput: "failed",
    } as const;
    const pass = {
      ...fail,
      id: "rerun",
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "passed (ordinary output)",
    } as const;
    const contradict = {
      ...pass,
      id: "contradiction",
      command: reportingCommand,
      startedAtMs: 200,
      completedAtMs: 210,
      aggregatedOutput: JSON.stringify({
        schema: "codexbun-check/v1",
        check: "reporter",
        scope,
        finishedAtMs: 205,
        counts: { passed: 0, failed: 42, skipped: 0 },
      }),
    } as const;
    const patch = {
      id: "patch",
      type: "fileChange",
      status: "completed",
      changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
    } as const;
    for (const [turnId, prompt, items] of [
      ["turn-A", "Run the example check.", [fail]],
      ["turn-B", "Fix the file and rerun the example check.", [patch, pass, contradict]],
    ] as const) {
      activeTurn = turnId;
      await vi.waitFor(() =>
        host.submitMessage({ requestId: turnId, text: prompt, workspacePath: workspace }),
      );
      await vi.waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ type: "turn", turnId })),
      );
      for (const item of items) {
        if (item.type === "commandExecution")
          callbacks!.onNotification({
            method: "item/started",
            params: {
              threadId,
              turnId,
              item: {
                ...item,
                status: "inProgress",
                exitCode: null,
                aggregatedOutput: null,
              },
            },
          });
        callbacks!.onNotification({ method: "item/completed", params: { threadId, turnId, item } });
      }
      if (turnId === "turn-B")
        callbacks!.onNotification({
          method: "thread/tokenUsage/updated",
          params: {
            threadId,
            turnId,
            tokenUsage: {
              total: { totalTokens: 100_000 },
              last: { totalTokens: 1_234 },
              modelContextWindow: 8_192,
            },
          },
        });
      callbacks!.onNotification({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
      stored.push({ id: turnId, status: "completed", items: [...items] });
      await vi.waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ type: "completed", turnId })),
      );
    }
    expect(events.find((event) => event.type === "fileChange")).toMatchObject({
      checksChanged: [{ threadId, turnId: "turn-A", itemId: "fail" }],
    });
    const mobile = new MobileTranscript(threadId, "turn-B");
    let desktop = chatReducer(initialChatState(workspace), {
      type: "historyLoaded",
      workspacePath: workspace,
      attempt: 0,
      threadId,
      turns: [],
    });
    for (const event of events) {
      mobile.observe(event);
      if (event.type === "turn")
        desktop = chatReducer(desktop, {
          type: "submit",
          requestId: event.turnId,
          threadId,
          promptOverride: "Run a check",
        });
      if ("turnId" in event)
        desktop = chatReducer(desktop, {
          type: "receive",
          message: {
            event,
            workspacePath: workspace,
            requestId: event.turnId,
          },
        });
    }
    const first = desktop.turns.find((turn) => turn.turnId === "turn-A")!;
    expect(first.contextUsage).toBeUndefined();
    expect(desktop.turns.find((turn) => turn.turnId === "turn-B")?.contextUsage).toEqual({
      used: 1_234,
      window: 8_192,
    });
    const original = first.items.find((item) => item.kind === "command" && item.itemId === "fail");
    if (original?.kind !== "command") throw new Error("Missing original desktop command");
    expect(readTurnCheck(first, original, loadedCheckChanges(desktop.turns))).toMatchObject({
      outcome: "failed",
      freshness: "changedAfter",
    });
    expect(
      desktop.turns.flatMap((turn) => turn.items).find((item) => item.itemId === "contradiction"),
    ).toMatchObject({
      status: "completed",
      exitCode: 0,
      check: { outcome: "unknown" },
    });
    expect(mobile.lines("stream").filter((row) => row.role === "command")).toMatchObject([
      { status: "completed", check: { outcome: "passed" } },
      { status: "completed", exitCode: 0, check: { outcome: "unknown" } },
    ]);

    // Load A without B, as on a separate history page. Freshness comes from the observed patch.
    const b = stored.pop()!;
    const read = () =>
      host.readProjectCheckHistory(workspace, binary, owner.signal, threadId, true);
    const oldPage = await read();
    expect(oldPage[0].events[0]).toMatchObject({
      check: { outcome: "failed", freshness: "changedAfter" },
    });
    stored.push(b);
    const restored = await read();
    const restoredTurn = restored.find(({ turnId }) => turnId === "turn-B");
    expect(restoredTurn).toBeDefined();
    expect(restoredTurn).not.toHaveProperty("contextUsage");
    expect(restoredTurn?.events.every((event) => !("contextUsage" in event))).toBe(true);
    const replay = timelinePage(restored).lines.filter((row) => row.role === "command");
    expect(
      replay.map((row) => [row.check?.rowId === row.id, row.check?.outcome, row.check?.freshness]),
    ).toEqual([
      [true, "failed", "changedAfter"],
      [true, "passed", "unknown"],
      [true, "unknown", "unknown"],
    ]);
    expect(mobile.lines("stream")).toContainEqual(
      expect.objectContaining({
        role: "activity",
        kind: "file",
        status: "completed",
        checkChanges: [replay[0].id],
      }),
    );
    expect(replay[2].check).not.toHaveProperty("counts");
    expect(replay.every((row) => row.check && !("workspaceRoot" in row.check))).toBe(true);
    const cold = timelinePage(
      await readProjectCheckHistory(
        createProjectChecks(),
        workspace,
        binary,
        owner.signal,
        threadId,
        true,
      ),
    ).lines.filter((row) => row.role === "command");
    expect(cold.map((row) => row.check?.outcome)).toEqual([undefined, undefined, "unknown"]);
    // Neither changed command text nor a replacement exit code can reuse the saved evidence.
    stored[0].items = [{ ...fail, command: reportingCommand }];
    stored[1].items = [patch, { ...pass, exitCode: 1 }, contradict];
    expect(
      timelinePage(await read())
        .lines.filter((row) => row.role === "command")
        .map((row) => row.check?.outcome),
    ).toEqual([undefined, undefined, "unknown"]);
    // A new client with colliding App Server IDs must not change or replay the first client's result.
    const other = checks.openLive(workspace, undefined, owner.signal);
    other.observe({ type: "turn", threadId, turnId: "turn-A" });
    const patchEvent = events.find((event) => event.type === "fileChange")!;
    if (patchEvent.type !== "fileChange") throw new Error("Expected confirmed patch");
    const { checksChanged: _, ...withoutEvidence } = patchEvent;
    expect(other.observe({ ...withoutEvidence, turnId: "turn-A" })).not.toHaveProperty(
      "checksChanged",
    );
    stored[0].items = [fail];
    expect((await read())[0].events[0]).not.toHaveProperty("check");
    other.close();
    expect(request.mock.calls.map(([method]) => method)).toEqual([
      "thread/start",
      "turn/start",
      "turn/start",
      "thread/read",
      "thread/read",
      "thread/read",
      "thread/read",
      "thread/read",
    ]);
  } finally {
    await host.close();
    owner.abort();
    rmSync(workspace, { force: true, recursive: true });
  }
});

test("a cold timed report can be invalidated by the next patch on the verified resumed thread", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-check-cold-")));
  const workspace = join(root, "project");
  const binary = join(root, "fixture.exe");
  const threadId = "3a1a3c73-c1a0-4664-944b-3f005e8cec06";
  const scope = ["src/feature.ts"];
  const command = "vp run check:report";
  const checks = createProjectChecks();
  const events: ConversationEvent[] = [];
  const stored = [
    {
      id: "previous",
      status: "completed",
      items: [
        {
          type: "commandExecution",
          id: "verified",
          status: "completed",
          exitCode: 0,
          cwd: workspace,
          command,
          startedAtMs: 100,
          completedAtMs: 140,
          aggregatedOutput: JSON.stringify({
            schema: "codexbun-check/v1",
            check: "feature",
            scope,
            finishedAtMs: 125,
            counts: { passed: 3, failed: 0, skipped: 1 },
          }),
        },
      ],
    },
  ];
  mkdirSync(workspace);
  writeFileSync(
    join(workspace, projectCheckDefinitionFile),
    JSON.stringify({
      version: 1,
      checks: [{ id: "feature", label: "Feature", command, scope, report: "stdout-v1" }],
    }),
  );
  const store = createThreadStore(join(root, "sessions"));
  store.select(workspace);
  store.bind(workspace, threadId);
  const host = createWindowWorkspace(
    async () => [],
    { binary, projectChecks: checks, onEvent: () => {} },
    ({ event }) => {
      if (
        event.type === "turn" ||
        event.type === "completed" ||
        event.type === "fileChange" ||
        event.type === "commandStarted" ||
        event.type === "commandCompleted"
      )
        events.push(event);
    },
    store,
  );
  let notify: Parameters<typeof openAppServer>[0]["onNotification"] | undefined;
  const request = vi.fn(async (method: string) => {
    const thread = {
      id: threadId,
      cwd: workspace,
      ephemeral: false,
      archived: false,
      turns: stored,
    };
    if (method === "thread/read") return { thread };
    if (method === "thread/resume") return { ...readOnlyReceipt(threadId, workspace), thread };
    if (method === "turn/start") return { turn: { id: "edit" } };
    throw new Error(`Unexpected ${method}`);
  });
  vi.mocked(openAppServer).mockImplementation(async (options) => {
    if (options.conversation) notify = options.onNotification;
    return { request, close: vi.fn(async () => {}) };
  });
  const owner = new AbortController();
  try {
    const cold = await host.getConversationHistory({ workspacePath: workspace });
    expect(cold[0].events[0]).toMatchObject({
      check: { outcome: "passed", freshness: "unknown", counts: { passed: 3 } },
    });
    const [oldRow] = timelinePage(cold).lines.filter((row) => row.role === "command");
    host.submitMessage({
      workspacePath: workspace,
      requestId: "edit-now",
      text: "Edit the feature file",
    });
    await vi.waitFor(() =>
      expect(events).toContainEqual(expect.objectContaining({ type: "turn", turnId: "edit" })),
    );
    notify!({
      method: "item/completed",
      params: {
        threadId,
        turnId: "edit",
        item: {
          id: "patch",
          type: "fileChange",
          status: "completed",
          changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
        },
      },
    });
    const live = events.find((event) => event.type === "fileChange")!;
    expect(live).toMatchObject({
      checksChanged: [{ threadId, turnId: "previous", itemId: "verified" }],
    });
    const phone = new MobileTranscript(threadId, "edit");
    phone.observe(live);
    expect(phone.lines("stream")[0]).toMatchObject({ checkChanges: [oldRow.id] });
    expect(
      (await readProjectCheckHistory(checks, workspace, binary, owner.signal, threadId, true))[0]
        .events[0],
    ).toMatchObject({ check: { outcome: "passed", freshness: "changedAfter" } });
    notify!({
      method: "turn/completed",
      params: { threadId, turn: { id: "edit", status: "completed" } },
    });
  } finally {
    await host.close();
    owner.abort();
    rmSync(root, { force: true, recursive: true });
  }
});

test("verified cursor chains carry patch freshness to older desktop and phone pages only", async () => {
  const workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-check-pages-")));
  const threadId = "893f47c8-78f4-4f61-907c-1faf68664d36";
  const otherThread = "986e3392-2669-46a2-a2df-8e00ef00b573";
  const scope = ["src/feature.ts"];
  const command = "vp run check:report";
  const checks = createProjectChecks();
  const turn = (id: string, ...items: object[]) => ({
    id,
    status: "completed",
    durationMs: 50,
    itemsView: "full",
    items,
  });
  const patch = (status: string) => ({
    id: "patch",
    type: "fileChange",
    status,
    changes: [{ path: join(workspace, scope[0]), diff: "+changed", kind: { type: "add" } }],
  });
  const older = turn("old", {
    id: "verified",
    type: "commandExecution",
    status: "completed",
    exitCode: 0,
    cwd: workspace,
    command,
    startedAtMs: 100,
    completedAtMs: 150,
    aggregatedOutput: JSON.stringify({
      schema: "codexbun-check/v1",
      check: "feature",
      scope,
      finishedAtMs: 130,
      counts: { passed: 3, failed: 0, skipped: 0 },
    }),
  });
  const request = vi.fn(async (method: string, p: Record<string, unknown>) => {
    const meta = (id: string) => ({
      id,
      source: "cli",
      cwd: workspace,
      ephemeral: false,
      archived: false,
      updatedAt: 1234,
      status: { type: "notLoaded" },
    });
    if (method === "thread/list")
      return { data: [meta(threadId), meta(otherThread)], nextCursor: null };
    if (method === "thread/read") return { thread: { ...meta(String(p.threadId)), turns: [] } };
    if (method !== "thread/turns/list") throw new Error(`Unexpected ${method}`);
    if (p.cursor === "after-patch") return { data: [turn("middle")], nextCursor: "before-old" };
    if (p.cursor === "before-old" || p.cursor === "different-chain")
      return { data: [older], nextCursor: null };
    if (p.cursor !== undefined) throw new Error(`Unexpected cursor ${JSON.stringify(p.cursor)}`);
    return p.limit === 1
      ? { data: [turn("new", patch("completed"))], nextCursor: "after-patch" }
      : { data: [turn("unconfirmed", patch("inProgress"))], nextCursor: "different-chain" };
  });
  vi.mocked(openAppServer).mockResolvedValue({ request, close: async () => {} });
  const owner = new AbortController();
  const read = (before?: string, id = threadId, limit: 1 | 3 = 1) =>
    readProjectCheckHistory(
      checks,
      workspace,
      undefined,
      owner.signal,
      id,
      true,
      [],
      undefined,
      undefined,
      undefined,
      { before, limit, fresh: true },
    );
  const expectFreshness = (turns: Awaited<ReturnType<typeof read>>, freshness: string) => {
    const [restored] = turns;
    const command = restored.events.find((event) => event.type === "commandCompleted");
    expect(command).toMatchObject({ check: { outcome: "passed", freshness } });
    expect(timelinePage(turns).lines.find((row) => row.role === "command")).toMatchObject({
      check: { outcome: "passed", freshness },
    });
  };
  try {
    writeFileSync(
      join(workspace, projectCheckDefinitionFile),
      JSON.stringify({
        version: 1,
        checks: [{ id: "feature", label: "Feature", command, scope, report: "stdout-v1" }],
      }),
    );
    const [head] = await read();
    expect(head.historyBefore).toMatch(/^[a-f0-9]{64}$/);
    const [middle] = await read(head.historyBefore);
    expect(middle.turnId).toBe("middle");
    expect(middle.historyBefore).toMatch(/^[a-f0-9]{64}$/);
    await expect(read("0".repeat(64))).rejects.toThrow("历史分页已失效");
    await expect(read(middle.historyBefore, otherThread)).rejects.toThrow("历史分页已失效");
    const [unrelated] = await read(undefined, threadId, 3);
    expect(unrelated.historyBefore).not.toBe(middle.historyBefore);
    expectFreshness(await read(unrelated.historyBefore), "unknown");
    expectFreshness(await read(middle.historyBefore), "changedAfter");
    expectFreshness(await read(unrelated.historyBefore), "unknown");
    expect(request.mock.calls.filter(([method]) => method === "thread/turns/list")).toHaveLength(6);
  } finally {
    owner.abort();
    rmSync(workspace, { force: true, recursive: true });
  }
});
