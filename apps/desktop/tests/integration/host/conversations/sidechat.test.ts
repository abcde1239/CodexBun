import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openAppServer } from "@host/codex/client/appServer.ts";
import { LostTurnReceipt, recoveryNotice } from "@host/codex/turns/turnReconciliation.ts";
import { unavailableDesktopTool } from "@host/codex/turns/desktopToolProtocol.ts";
import { createWindowWorkspace } from "@host/workspace/createWindowWorkspace.ts";
import { createConcurrentWindowWorkspace } from "@host/workspace/lanes/concurrentWindowWorkspace.ts";
import { createThreadStore } from "@host/workspace/threads/store/threadStore.ts";
import type {
  ConversationEvent,
  DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";
import { SIDE_CHAT_PROMPT_LIMIT, type SideChatProgress } from "@shared/conversation/sidechat.ts";
import {
  collectReply,
  collectSideChatSummary,
  SIDE_CHAT_REPLY_LIMIT,
} from "@host/workspace/sidechat/reply.ts";
import { createSideChat } from "@host/workspace/sidechat/controller.ts";
import * as executionRecords from "@host/orchestration/execution/executionRecord.ts";
import { fixturePng } from "../../../fixtures/generatedArtifact.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));
const project = resolve(".");
const input = (text: string) => ({ workspacePath: project, text });

test.runIf(process.platform === "win32").each([
  ["thread/start", "Computer disabled"],
  ["thread/start", "project changed"],
  ["account/read", "Computer disabled"],
  ["account/read", "project changed"],
] as const)("rejects selected side Computer after %s starts and %s", async (blocked, change) => {
  const workspacePath = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-side-computer-")));
  const store = createThreadStore(join(workspacePath, "index"));
  store.select(workspacePath);
  const threadId = "side-computer-thread";
  const reached = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let computerEnabled = true;
  let projectCurrent = true;
  const starts = vi.fn();
  const accountReads = vi.fn();
  const exclusive = vi.fn();
  vi.mocked(openAppServer).mockImplementation(async ({ onNotification }) => ({
    computerProvider: () => ({ endpoint: "https://api.openai.com/v1", native: true }),
    close: async () => {},
    async request(method, params) {
      if (method === blocked) {
        reached.resolve();
        await release.promise;
      }
      if (method === "thread/start" || method === "thread/resume")
        return {
          ...readOnlyReceipt(threadId, workspacePath),
          model: "fixture",
          modelProvider: "fixture",
        };
      if (method === "account/read") {
        accountReads();
        return { account: { type: "apiKey" } };
      }
      if (method !== "turn/start") throw new Error(`Unexpected request: ${method}`);
      starts(params);
      const turn = { id: "side-turn", status: "completed" };
      onNotification({ method: "turn/completed", params: { threadId, turn } });
      return { turn };
    },
  }));
  const host = createWindowWorkspace(
    async () => [],
    {
      onEvent() {},
      computerWindowEnabled: () => computerEnabled,
      sideProjectCurrent: () => projectCurrent,
      computerRuntime: { resolveDriver: vi.fn(), exclusive },
    },
    vi.fn(),
    store,
  );
  try {
    await host.getConversationHistory({ workspacePath });
    const selected = host.sendSideChat({
      workspacePath,
      text: "@Computer inspect this window",
      requestId: "selected",
      conversationId: "side-computer",
      expectedThreadId: null,
      computerUse: true,
    });
    const rejection = selected.catch((error: unknown) => error);
    await reached.promise;
    if (change === "Computer disabled") computerEnabled = false;
    else projectCurrent = false;
    release.resolve();
    expect(await rejection).toMatchObject({ message: "电脑操控已关闭或会话已切换。" });
    expect(starts).not.toHaveBeenCalled();
    expect(exclusive).not.toHaveBeenCalled();
    const reads = accountReads.mock.calls.length;
    projectCurrent = true;
    await host.sendSideChat({ workspacePath, text: "ordinary side message" });
    expect(starts).toHaveBeenCalledOnce();
    expect(starts.mock.lastCall?.[0]).toMatchObject({
      additionalContext: {
        "codexbun-computer": { value: expect.stringContaining("Computer is not selected") },
      },
    });
    expect(accountReads).toHaveBeenCalledTimes(reads);
  } finally {
    release.resolve();
    await host.close();
    rmSync(workspacePath, { recursive: true, force: true });
  }
});

test.each([
  ["single-lane", createWindowWorkspace, undefined],
  ["concurrent", createConcurrentWindowWorkspace, true],
] as const)(
  "%s window answers and closes ordinary side-chat questions on their owning turn",
  async (_, createWorkspace, detach) => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "codexbun-side-questions-")));
    const workspacePath = realpathSync.native(project);
    const store = createThreadStore(join(root, "index"));
    store.select(workspacePath);
    const onSideChatProgress = vi.fn<(message: SideChatProgress) => void>();
    const publish = vi.fn<(message: DesktopConversationEvent) => void>();
    const window = createWorkspace(
      async () => [],
      { onEvent() {}, onSideChatProgress },
      publish,
      store,
    );
    const threadId = "side-thread";
    const first = "side-other-thread";
    const turnId = "same-turn-id";
    const itemId = "same-item-id";
    const transports: ReturnType<typeof mockTransport>[] = [];
    function mockTransport(callbacks: Parameters<typeof openAppServer>[0], threadId: string) {
      const route = { threadId, turnId, itemId };
      return {
        clarify(callId: string, overrides: Partial<typeof route> = {}) {
          return callbacks.onDesktopToolCall!(
            {
              threadId,
              turnId,
              callId,
              tool: "clarify",
              arguments: {
                questions: [{ question: "Which files?", choices: ["Current file", "All files"] }],
              },
              ...overrides,
            },
            new AbortController().signal,
          );
        },
        question(id: string, overrides: Partial<typeof route> = {}) {
          const reply = vi.fn(() => true);
          callbacks.onUserInput!(
            {
              method: "item/tool/requestUserInput",
              id,
              params: {
                ...route,
                ...overrides,
                isBlocking: false,
                questions: [
                  {
                    id: "scope",
                    isOther: false,
                    isSecret: false,
                    header: "范围",
                    question: "要处理哪些文件？",
                    options: [{ label: "当前文件", description: "仅处理此文件" }],
                  },
                ],
              },
            },
            reply,
          );
          return reply;
        },
        resolve(id: string) {
          callbacks.onNotification({
            method: "serverRequest/resolved",
            params: { threadId, requestId: id },
          });
        },
        finish() {
          callbacks.onNotification({
            method: "turn/completed",
            params: { threadId, turn: { id: turnId, status: "completed" } },
          });
        },
        close: vi.fn(async () => {}),
        request: vi.fn(async (method: string) => {
          if (method === "thread/start") return readOnlyReceipt(threadId, workspacePath);
          if (method !== "turn/start") throw new Error(method);
          return { turn: { id: turnId } };
        }),
      };
    }
    vi.mocked(openAppServer)
      .mockReset()
      .mockImplementation(async (callbacks) => {
        const transport = mockTransport(callbacks, transports.length ? threadId : first);
        transports.push(transport);
        return { ...transport, defaultQuestionTool: true };
      });
    const send = (
      conversationId: string,
      requestId: string,
      expectedThreadId: string | null = null,
    ) => {
      const run = window.sendSideChat({
        workspacePath,
        conversationId,
        requestId,
        expectedThreadId,
        text: "ordinary side turn",
      });
      void run.catch(() => {});
      return run;
    };
    const latest = (id: string) =>
      onSideChatProgress.mock.calls.findLast(([message]) => message.requestId === id)?.[0];
    const started = (id: string) => vi.waitFor(() => expect(latest(id)?.turnId).toBe(turnId));
    try {
      const runA = send("tab-a", "send-a");
      await started("send-a");
      const runB = send("tab-b", "send-b");
      await started("send-b");
      const [a, b] = transports;
      expect(vi.mocked(openAppServer).mock.calls[1][0].defaultModeQuestions).toBe(true);
      expect(b.request).toHaveBeenCalledWith(
        "thread/start",
        expect.objectContaining({
          config: expect.objectContaining({ "features.default_mode_request_user_input": true }),
          dynamicTools: expect.arrayContaining([expect.objectContaining({ name: "clarify" })]),
        }),
      );
      expect(b.request).toHaveBeenLastCalledWith("turn/start", {
        threadId,
        input: [{ type: "text", text: "ordinary side turn", text_elements: [] }],
        additionalContext: {
          "codexbun-clarify": {
            kind: "application",
            value: expect.stringContaining("call clarify"),
          },
        },
      });
      const unrelated = b.question("foreign", { turnId: "not-ours" });
      expect(unrelated).toHaveBeenCalledExactlyOnceWith();
      expect(latest("send-b")?.questions).toEqual([]);

      const closedA = a.question("engine-1");
      const reply = b.question("engine-1");
      const resolved = b.question("engine-2");
      const pending = latest("send-b")?.questions ?? [];
      expect(pending).toHaveLength(2);
      expect(pending[0]).toMatchObject({ mode: "default", threadId, turnId, itemId });
      b.resolve("engine-2");
      expect(latest("send-b")?.questions).toEqual([pending[0]]);
      expect(latest("send-b")?.answeredQuestions).toEqual([]);
      expect(resolved).not.toHaveBeenCalled();
      expect(publish.mock.calls.every(([msg]) => !msg.event.type.startsWith("planQuestion"))).toBe(
        true,
      );
      const answer = {
        workspacePath,
        requestId: "send-b",
        threadId,
        turnId,
        itemId,
        questionKey: pending[0].questionKey,
        answers: { scope: "当前文件" },
      };
      for (const wrong of [
        { workspacePath: root },
        { threadId: first, requestId: "send-a" },
        { requestId: "unexpected" },
        { turnId: "previous-turn" },
        { itemId: "other-item" },
        { questionKey: latest("send-a")!.questions![0].questionKey },
        { questionKey: pending[1].questionKey },
        { answers: { scope: "不在选项中" } },
      ])
        expect(() => window.answerPlanQuestion({ ...answer, ...wrong })).toThrow();
      expect(reply).not.toHaveBeenCalled();
      expect(window.answerPlanQuestion(answer)).toEqual({ answered: true });
      expect(reply).toHaveBeenCalledExactlyOnceWith({ scope: { answers: ["当前文件"] } });
      const answeredQuestions = [
        { itemId, questions: [{ question: "要处理哪些文件？", answer: "当前文件" }] },
      ];
      expect(latest("send-b")?.questions).toEqual([]);
      expect(latest("send-b")?.answeredQuestions).toEqual(answeredQuestions);
      expect(latest("send-a")?.answeredQuestions).toEqual([]);
      expect(() => window.answerPlanQuestion(answer)).toThrow();
      const unanswered = b.question("engine-finished");
      const finishedKey = latest("send-b")?.questions?.[0]?.questionKey;
      expect(finishedKey).toBeDefined();
      b.finish();
      await expect(runB).resolves.toMatchObject({ threadId, answeredQuestions });
      expect(unanswered).toHaveBeenCalledExactlyOnceWith();
      expect(latest("send-b")?.questions).toEqual([]);
      expect(latest("send-b")?.answeredQuestions).toEqual(answeredQuestions);
      expect(() => window.answerPlanQuestion({ ...answer, questionKey: finishedKey! })).toThrow();
      expect(closedA).not.toHaveBeenCalled();
      await window.resetSideChat({ workspacePath, conversationId: "tab-a", detach });
      await expect(runA).rejects.toThrow();
      expect(closedA).toHaveBeenCalledExactlyOnceWith();
      expect(latest("send-a")?.questions).toEqual([]);
      expect(a.close).toHaveBeenCalledOnce();

      const runNext = send("tab-b", "send-next", threadId);
      await started("send-next");
      expect(await b.clarify("foreign", { threadId: first })).toEqual(unavailableDesktopTool);
      const clarifying = b.clarify("files");
      await vi.waitFor(() => expect(latest("send-next")?.questions).toHaveLength(1));
      const card = latest("send-next")!.questions![0];
      expect(card.questions[0]).toMatchObject({ question: "Which files?", allowOther: true });
      expect(() =>
        window.answerPlanQuestion({
          ...card,
          workspacePath,
          requestId: "send-b",
          answers: { [card.questions[0].id]: "Current folder" },
        }),
      ).toThrow();
      expect(
        window.answerPlanQuestion({
          ...card,
          workspacePath,
          requestId: "send-next",
          answers: { [card.questions[0].id]: "Current folder" },
        }),
      ).toEqual({ answered: true });
      const clarification = await clarifying;
      expect(clarification.success).toBe(true);
      expect(JSON.parse(clarification.contentItems[0].text)).toMatchObject({
        outcome: "submitted",
        responses: [{ user_response: "Current folder" }],
      });
      const dropped = b.question("engine-3");
      expect(latest("send-next")?.questions).toHaveLength(1);
      expect(latest("send-next")?.answeredQuestions).toEqual([
        {
          itemId: card.itemId,
          questions: [{ question: "Which files?", answer: "Current folder" }],
        },
      ]);
      const lastKey = latest("send-next")!.questions![0].questionKey;
      await window.close();
      await expect(runNext).rejects.toThrow();
      expect(dropped).toHaveBeenCalledExactlyOnceWith();
      expect(b.close).toHaveBeenCalledOnce();
      expect(() =>
        window.answerPlanQuestion({
          ...answer,
          requestId: "send-next",
          questionKey: lastKey,
        }),
      ).toThrow();
    } finally {
      await window.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a side-chat attachment-only turn streams and returns its validated generated image", async () => {
  const threadId = "side";
  const turnId = "turn-image";
  const result = fixturePng();
  const onProgress = vi.fn();
  const side = createSideChat({
    onProgress,
    artifactReceipts: { remember: () => true, matches: () => true },
  });
  vi.mocked(openAppServer).mockImplementationOnce(async ({ onNotification }) => ({
    close: vi.fn(async () => {}),
    async request(method, params) {
      if (method === "thread/start") return readOnlyReceipt(threadId, project);
      expect(method).toBe("turn/start");
      expect(JSON.stringify(params)).toContain("attached example");
      onNotification({
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: {
            id: "image",
            type: "imageGeneration",
            status: "completed",
            savedPath: join(project, "generated_images", threadId, "image.png"),
            result,
          },
        },
      });
      onNotification({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
      return { turn: { id: turnId } };
    },
  }));
  try {
    const picture = expect.objectContaining({
      type: "generatedArtifact",
      threadId,
      turnId,
      base64: result,
    });
    const send = side.send({
      ...input(""),
      requestId: "file",
      attachments: [
        {
          name: "example.txt",
          mimeType: "text/plain",
          base64: Buffer.from("attached example").toString("base64"),
        },
      ],
    });
    await expect(send).resolves.toMatchObject({ text: "", generatedArtifacts: [picture] });
    expect(onProgress).toHaveBeenCalledWith(
      expect.objectContaining({ generatedArtifacts: [picture] }),
    );
  } finally {
    await side.close();
  }
});

test("changes verified policy on the same side thread and routes one scoped command answer", async () => {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const reply = vi.fn();
  const publish = vi.fn();
  let canUseFullAccess = true;
  const approvalReady = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const side = createSideChat({ publish, fullAccessAvailable: () => canUseFullAccess });
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async (server) => {
      let turn = "";
      return {
        close: async () => {},
        async request(method, inputParams) {
          const params = inputParams as Record<string, unknown>;
          calls.push({ method, params });
          if (method === "thread/start" || method === "thread/resume") {
            const fixture = readOnlyReceipt("side-stable", project);
            const sandbox =
              params.sandbox === "danger-full-access"
                ? { type: "dangerFullAccess" }
                : fixture.sandbox;
            return {
              ...fixture,
              thread: { ...fixture.thread, turns: [] },
              sandbox,
              approvalPolicy: params.approvalPolicy,
              approvalsReviewer: params.approvalsReviewer,
              model: "fixture-model",
            };
          }
          if (method !== "turn/start") throw new Error(method);
          turn = `turn-${calls.length}`;
          const scope = { threadId: "side-stable", turnId: turn };
          if (server.onCommandApproval) {
            const params = { ...scope, itemId: "item", command: "git status", cwd: project };
            server.onCommandApproval(
              { method: "item/commandExecution/requestApproval", params },
              reply,
              new AbortController().signal,
            );
            approvalReady.resolve();
            void finish.promise.then(() =>
              server.onNotification({
                method: "turn/completed",
                params: { threadId: "side-stable", turn: { id: turn, status: "completed" } },
              }),
            );
          } else
            server.onNotification({
              method: "turn/completed",
              params: { threadId: "side-stable", turn: { id: turn, status: "completed" } },
            });
          return { turn: { id: turn } };
        },
      };
    });
  const send = (
    permissionMode: "read-only" | "request-approval" | "auto-review" | "full-access",
    expectedThreadId: string | null,
  ) =>
    side.send({
      ...input("fixture"),
      requestId: permissionMode,
      conversationId: "side-a",
      permissionMode,
      expectedThreadId,
    });
  try {
    await expect(send("read-only", null)).resolves.toMatchObject({ threadId: "side-stable" });
    await expect(send("full-access", "other")).rejects.toThrow("已切换");
    const approved = send("request-approval", "side-stable");
    await Promise.race([approvalReady.promise, approved]);
    await vi.waitFor(() =>
      expect(
        publish.mock.calls.some(([message]) => message.event.type === "commandApprovalRequested"),
      ).toBe(true),
    );
    const approval = publish.mock.calls.find(
      ([message]) => message.event.type === "commandApprovalRequested",
    )![0];
    const { threadId, turnId, itemId, approvalKey } = approval.event;
    const answer = {
      workspacePath: project,
      requestId: approval.requestId,
      threadId,
      turnId,
      itemId,
      approvalKey,
      decision: "decline" as const,
    };
    expect(side.decide({ ...answer, requestId: "side-b" }, "command")).toBe(false);
    expect(side.decide(answer, "command")).toBe(true);
    await vi.waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith("decline"));
    expect(side.decide(answer, "command")).toBe(false);
    finish.resolve();
    await approved;
    await expect(send("auto-review", "side-stable")).resolves.toMatchObject({
      threadId: "side-stable",
    });
    await expect(send("full-access", "side-stable")).resolves.toMatchObject({
      threadId: "side-stable",
    });
    canUseFullAccess = false;
    await expect(send("full-access", "side-stable")).rejects.toThrow("已关闭完全访问");
    expect(
      calls
        .filter(({ method }) => method.startsWith("thread/"))
        .map(({ method, params }) => [
          method,
          params.threadId,
          params.sandbox,
          params.approvalPolicy,
          params.approvalsReviewer,
        ]),
    ).toEqual([
      ["thread/start", undefined, "read-only", "never", "user"],
      ["thread/resume", "side-stable", "workspace-write", "on-request", "user"],
      ["thread/resume", "side-stable", "workspace-write", "on-request", "auto_review"],
      ["thread/resume", "side-stable", "danger-full-access", "never", "user"],
    ]);
    expect(calls.filter(({ method }) => method === "turn/start")).toHaveLength(4);
  } finally {
    finish.resolve();
    await side.close();
  }
});

test("side summary keeps successful sources and children local to one accumulator", () => {
  const a = collectSideChatSummary();
  const b = collectSideChatSummary();
  const target = { threadId: "side-a", turnId: "turn-a", itemId: "mcp" };
  a.observe({
    ...target,
    type: "mcpToolCall",
    stage: "completed",
    server: "docs",
    tool: "query",
    status: "completed",
  });
  b.observe({
    ...target,
    type: "mcpToolCall",
    stage: "completed",
    server: "MCP",
    tool: "query",
    status: "completed",
  });
  expect(a.snapshot()).toEqual({ files: [], servers: ["docs"], children: [] });
  expect(b.snapshot()).toEqual({ files: [], servers: [], children: [] });
});

test("starts one read-only thread without an approval handler and sends only the new prompt per turn", async () => {
  const requests: [string, object][] = [];
  const close = vi.fn(async () => {});
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async (options) => ({
      close,
      async request(method, params) {
        requests.push([method, params]);
        if (method === "thread/start")
          return {
            ...readOnlyReceipt("side", project),
            model: "fixture-side",
            reasoningEffort: "high",
          };
        if (method !== "turn/start") throw new Error(method);
        const turnId = `turn-${requests.length}`;
        const scoped = { threadId: "side", turnId };
        const notify = options.onNotification;
        expect(options.onFileApproval).toBeUndefined();
        for (const [threadId, text] of [
          ["side", turnId],
          ["main", "main secret"],
        ]) {
          notify({
            method: "item/agentMessage/delta",
            params: { ...scoped, threadId, itemId: "a", delta: text + " partial" },
          });
          notify({
            method: "item/completed",
            params: { ...scoped, threadId, item: { id: "a", type: "agentMessage", text } },
          });
        }
        notify({
          method: "item/agentMessage/delta",
          params: { ...scoped, itemId: "b", delta: "tail" },
        });
        notify({
          method: "turn/completed",
          params: { threadId: "side", turn: { id: turnId, status: "completed" } },
        });
        return { turn: { id: turnId } };
      },
    }));
  const onProgress = vi.fn();
  const side = createSideChat({ binary: "fixture-codex", onProgress });
  await expect(side.send(input(" "))).rejects.toThrow();
  await expect(side.send(input("x".repeat(SIDE_CHAT_PROMPT_LIMIT + 1)))).rejects.toThrow("过长");
  expect(openAppServer).not.toHaveBeenCalled();
  const first = side.send({ ...input("private question"), requestId: "s1" });
  expect(side.busy()).toBe(true);
  await expect(side.send(input("duplicate"))).rejects.toThrow();
  await expect(first).resolves.toEqual({
    text: "turn-2\n\ntail",
    modelDisplay: { model: "fixture-side", effort: "high" },
  });
  expect(onProgress).toHaveBeenCalledExactlyOnceWith({
    workspacePath: project,
    requestId: "s1",
    threadId: "side",
    turnId: "turn-2",
    text: "turn-2 partial",
  });
  expect(side.busy()).toBe(false);
  await expect(
    side.send({ workspacePath: resolve("other"), text: "cross project" }),
  ).rejects.toThrow();
  await expect(side.send(input("follow up"))).resolves.toEqual({
    text: "turn-3\n\ntail",
    modelDisplay: { model: "fixture-side", effort: "high" },
  });
  expect(openAppServer).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([
    [
      "thread/start",
      {
        cwd: project,
        sandbox: "read-only",
        approvalPolicy: "never",
        approvalsReviewer: "user",
        runtimeWorkspaceRoots: [project],
      },
    ],
    ...["private question", "follow up"].map((text) => [
      "turn/start",
      { threadId: "side", input: [{ type: "text", text, text_elements: [] }] },
    ]),
  ]);
  await side.close();
  expect(close).toHaveBeenCalledTimes(1);
});

test("reports first side-chat body text once per owning turn, independently across tabs", async () => {
  const transports: Parameters<typeof openAppServer>[0][] = [];
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async (callbacks) => {
      const threadId = transports.length === 0 ? "side-a" : "side-b";
      transports.push(callbacks);
      let turns = 0;
      return {
        close: async () => {},
        async request(method) {
          if (method === "thread/start") return readOnlyReceipt(threadId, project);
          if (method === "turn/start") return { turn: { id: `turn-${++turns}` } };
          throw new Error(method);
        },
      };
    });
  const onFirstText = vi.fn();
  const side = createSideChat({ onFirstText });
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);

  async function start(tab: "a" | "b", turnId: string) {
    const threadId = `side-${tab}`;
    const route = { threadId, turnId, itemId: "item" };
    let emit!: (event: ConversationEvent) => void;
    let ownsTurn = () => false;
    const result = side.send({ ...input("prompt"), conversationId: tab }, (context) => {
      emit = (event) => context.emit(event);
      ownsTurn = () => context.current(threadId, turnId);
      return {};
    });
    // Cleanup may cancel a pending send if an assertion fails before completion.
    void result.catch(() => {});
    await vi.waitFor(() => expect(ownsTurn()).toBe(true));
    const { onNotification: notify } = transports[tab === "a" ? 0 : 1];
    return {
      route,
      emit,
      notify,
      ownsTurn,
      delta(delta: string, overrides: Partial<typeof route> = {}) {
        notify({ method: "item/agentMessage/delta", params: { ...route, ...overrides, delta } });
      },
      message(text: string) {
        notify({
          method: "item/completed",
          params: { ...route, item: { id: route.itemId, type: "agentMessage", text } },
        });
      },
      finish() {
        notify({
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "completed" } },
        });
        return result;
      },
    };
  }

  try {
    const a = await start("a", "turn-1");
    clock.mockReturnValue(5);
    const b = await start("b", "turn-1");

    clock.mockReturnValue(10);
    a.delta("other tab", { threadId: b.route.threadId });
    a.delta("other turn", { turnId: "foreign-turn" });
    a.notify({ method: "item/plan/delta", params: { ...a.route, delta: "not reply body" } });
    a.delta(" \n\t");
    b.message(" \n\t");
    a.emit({ ...a.route, type: "delta", text: "tool-scope text with matching IDs" });
    expect(onFirstText).not.toHaveBeenCalled();

    clock.mockReturnValue(20);
    a.delta("A");
    expect(onFirstText).toHaveBeenCalledExactlyOnceWith("side-a", "turn-1", 20);
    a.message("A final");
    expect(a.ownsTurn()).toBe(true);
    await expect(a.finish()).resolves.toMatchObject({ text: "A final" });

    clock.mockReturnValue(30);
    b.message("B");
    expect(onFirstText).toHaveBeenNthCalledWith(2, "side-b", "turn-1", 25);
    await expect(b.finish()).resolves.toMatchObject({ text: "B" });

    const followUp = await start("a", "turn-2");
    a.emit({
      ...followUp.route,
      itemId: "late",
      type: "message",
      text: "late from previous owner",
    });
    a.delta("late engine text", { itemId: "late" });
    expect(onFirstText).toHaveBeenCalledTimes(2);
    followUp.message("A follow-up");
    expect(onFirstText).toHaveBeenNthCalledWith(3, "side-a", "turn-2", 0);
    await expect(followUp.finish()).resolves.toMatchObject({ text: "A follow-up" });
    expect(onFirstText).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    await side.close();
  }
});

test.each(["completed", "interrupted", "failed", "running"] as const)(
  "side chat cannot attribute an observed %s without an engine turn receipt",
  async (status) => {
    const starts = vi.fn();
    vi.mocked(openAppServer)
      .mockReset()
      .mockResolvedValue({
        close: async () => {},
        async request(method) {
          if (method === "thread/start") return readOnlyReceipt("side", project);
          if (method !== "turn/start") throw new Error(method);
          starts();
          throw new LostTurnReceipt(status);
        },
      });
    const side = createSideChat({});
    try {
      await expect(side.send(input("prompt"))).rejects.toThrow(recoveryNotice.unknown);
      expect(starts).toHaveBeenCalledOnce();
    } finally {
      await side.close();
    }
  },
);

test("only the engine binds the side turn before tool events can publish", async () => {
  const route = { threadId: "side", turnId: "accepted" };
  const requested = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<{ turn: { id: string } }>();
  const starts = vi.fn();
  vi.mocked(openAppServer)
    .mockReset()
    .mockResolvedValue({
      close: async () => {},
      async request(method) {
        if (method === "thread/start") return readOnlyReceipt(route.threadId, project);
        if (method !== "turn/start") throw new Error(method);
        starts();
        requested.resolve();
        return receipt.promise;
      },
    });
  const publish = vi.fn();
  const side = createSideChat({ publish });
  let emit!: (event: ConversationEvent) => void;
  let owns!: (threadId: string, turnId?: string) => boolean;
  const send = side.send(
    { ...input("prompt"), conversationId: "tab", requestId: "send" },
    (scope) => {
      emit = (event) => scope.emit(event);
      owns = scope.current;
      return {};
    },
  );
  void send.catch(() => {});
  const approval = {
    ...route,
    type: "commandApprovalClosed",
    itemId: "item",
    approvalKey: "approval",
  } as const;
  try {
    await requested.promise;
    const notify = vi.mocked(openAppServer).mock.calls[0][0].onNotification;
    emit({ ...approval, turnId: "foreign" });
    expect(owns(route.threadId, "foreign")).toBe(false);
    emit(approval);
    expect(owns(route.threadId, route.turnId)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    notify({
      method: "item/agentMessage/delta",
      params: { ...route, itemId: "body", delta: "early reply" },
    });
    receipt.resolve({ turn: { id: route.turnId } });
    await vi.waitFor(() => expect(owns(route.threadId, route.turnId)).toBe(true));
    emit(approval);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ event: approval }));
    notify({
      method: "turn/completed",
      params: { threadId: route.threadId, turn: { id: route.turnId, status: "completed" } },
    });
    await expect(send).resolves.toMatchObject({ text: "early reply" });
    expect(starts).toHaveBeenCalledOnce();
  } finally {
    receipt.resolve({ turn: { id: route.turnId } });
    await side.close();
  }
});

test.each([
  ["empty completion", "completed", "", 0, undefined, "completed", 0],
  [
    "completion with late timing",
    "completed",
    "reply",
    undefined,
    { status: "completed", durationMs: 18 },
    "completed",
    18,
  ],
  ["interruption", "interrupted", "reply", 12, undefined, "interrupted", 12],
  [
    "conflicting receipt",
    "completed",
    "reply",
    15,
    { status: "failed", durationMs: 9 },
    "conflict",
    undefined,
  ],
  [
    "conflicting interruption",
    "interrupted",
    "reply",
    15,
    { status: "completed", durationMs: 9 },
    "conflict",
    undefined,
  ],
] as const)(
  "records %s from the owning engine without a first-text observer",
  async (_, status, text, durationMs, supplemental, terminal, confirmedDuration) => {
    const requestId = "send-1";
    const route = { threadId: "side", turnId: "accepted" };
    const requested = Promise.withResolvers<void>();
    const receipt = Promise.withResolvers<{ turn: { id: string } }>();
    vi.mocked(openAppServer)
      .mockReset()
      .mockResolvedValue({
        close: async () => {},
        async request(method) {
          if (method === "thread/start") return readOnlyReceipt(route.threadId, project);
          if (method !== "turn/start") throw new Error(method);
          requested.resolve();
          return receipt.promise;
        },
      });
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const projectRecord = vi.spyOn(executionRecords, "readExecutionRecord");
    const publish = vi.fn<(message: DesktopConversationEvent) => void>();
    const side = createSideChat({ publish });
    let emit!: (event: ConversationEvent) => void;
    const send = side.send({ ...input("prompt"), conversationId: "tab", requestId }, (scope) => {
      emit = (event) => scope.emit(event);
      return {};
    });
    void send.catch(() => {});
    const envelope = { workspacePath: project, requestId, sideChat: true };
    try {
      await requested.promise;
      const { onNotification: notify } = vi.mocked(openAppServer).mock.calls[0][0];
      const forged = { ...route, turnId: "unconfirmed" };
      emit({ ...forged, type: "turn" });
      emit({ ...forged, type: "completed", durationMs: 999 });
      expect(publish).not.toHaveBeenCalled();

      receipt.resolve({ turn: { id: route.turnId } });
      await vi.waitFor(() =>
        expect(publish).toHaveBeenCalledExactlyOnceWith({
          ...envelope,
          event: { ...route, type: "turn" },
        }),
      );
      emit({ ...route, type: "message", text: "forged first text", itemId: "tool-item" });
      emit({ ...route, type: "interrupted", durationMs: 999 });
      expect(publish).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(8);
      if (text)
        notify({
          method: "item/agentMessage/delta",
          params: { ...route, itemId: "body", delta: text },
        });
      notify({
        method: "turn/completed",
        params: { threadId: route.threadId, turn: { id: route.turnId, status, durationMs } },
      });
      if (supplemental)
        notify({
          method: "turn/completed",
          params: { threadId: route.threadId, turn: { id: route.turnId, ...supplemental } },
        });

      if (terminal === "conflict") {
        await expect(send).rejects.toThrow("无法核实原回合结果");
        expect(publish).toHaveBeenLastCalledWith({
          ...envelope,
          event: { type: "error", message: "", recoveryStatus: "unknown" },
        });
      } else {
        if (status === "interrupted") await expect(send).rejects.toThrow("侧聊回复已中断");
        else await expect(send).resolves.toMatchObject({ text, threadId: route.threadId });
        expect(publish).toHaveBeenLastCalledWith({
          ...envelope,
          event: { ...route, type: status, ...(durationMs === undefined ? {} : { durationMs }) },
        });
      }
      expect(publish).toHaveBeenCalledTimes(2);
      expect(projectRecord).toHaveReturnedWith({
        threadId: route.threadId,
        turn: {
          id: route.turnId,
          ...(terminal !== "conflict" && { status: terminal }),
          durationMs: confirmedDuration ?? null,
          items: text ? [{ type: "agentMessage", id: "body" }] : [],
        },
        host: {
          origin: "sidechat",
          workspacePath: project,
          requestId,
          firstTextMs: text ? 8 : undefined,
          ...(terminal === "conflict" && { unconfirmed: "conflict" }),
        },
      });
    } finally {
      projectRecord.mockRestore();
      clock.mockRestore();
      await side.close();
    }
  },
);

test("reset during cold start invalidates the pending send; cleanup holds the busy slot", async () => {
  const open = Promise.withResolvers<void>();
  const drain = Promise.withResolvers<void>();
  const request = vi.fn(async () => readOnlyReceipt("discard", project));
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementationOnce(async () => {
      await open.promise;
      return { request, close: () => drain.promise };
    })
    .mockRejectedValue(new Error("fresh handshake"));
  const side = createSideChat();
  const stale = side.send(input("never sent"));
  const rejected = expect(stale).rejects.toThrow();
  await vi.waitFor(() => expect(openAppServer).toHaveBeenCalledOnce());
  const reset = side.reset();
  expect(vi.mocked(openAppServer).mock.calls[0][0].signal?.aborted).toBe(true);
  open.resolve();
  await rejected;
  expect(side.busy()).toBe(true);
  await expect(side.send(input("too early"))).rejects.toThrow();
  expect(request.mock.calls).toHaveLength(1);
  drain.resolve();
  await reset;
  expect(side.busy()).toBe(false);
  await expect(side.send({ workspacePath: resolve("."), text: "fresh" })).rejects.toThrow(
    "fresh handshake",
  );
  expect(side.busy()).toBe(false);
  await side.close();
  await expect(side.send(input("after close"))).rejects.toThrow();
  expect(openAppServer).toHaveBeenCalledTimes(2);
});

test("a stalled side chat opening is cancelled without sending and releases the slot", async () => {
  vi.useFakeTimers();
  const side = createSideChat();
  const started = Promise.withResolvers<void>();
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementationOnce(async ({ signal }) => {
      started.resolve();
      return new Promise<never>((_, reject) =>
        signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
      );
    })
    .mockRejectedValueOnce(new Error("fresh handshake"));
  try {
    const failed = expect(side.send(input("wait"))).rejects.toThrow("侧聊连接超时");
    await started.promise;
    await vi.advanceTimersByTimeAsync(45000);
    await failed;
    expect(side.busy()).toBe(false);
    await expect(side.send(input("next"))).rejects.toThrow("fresh handshake");
    expect(openAppServer).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await side.close();
  }
});

test("side chat retires an unconfirmed send and resumes only on the next explicit message", async () => {
  const close = vi.fn(async () => {});
  const calls: string[] = [];
  const threadId = "side-stable";
  const onFirstText = vi.fn();
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async ({ onNotification }) => ({
      close,
      async request(method) {
        calls.push(method);
        if (method === "thread/start" || method === "thread/resume") {
          const receipt = readOnlyReceipt(threadId, project);
          return { ...receipt, thread: { ...receipt.thread, turns: [] } };
        }
        if (method !== "turn/start") throw new Error(method);
        const turn = { id: "fresh", status: "completed" };
        onNotification({
          method: "item/agentMessage/delta",
          params: { threadId, turnId: turn.id, itemId: "item", delta: "early reply" },
        });
        expect(onFirstText).not.toHaveBeenCalled();
        if (calls.length === 2) return {};
        onNotification({ method: "turn/completed", params: { threadId, turn } });
        return { turn };
      },
    }));
  const side = createSideChat({ onFirstText });
  try {
    await expect(side.send(input("uncertain"))).rejects.toThrow("无法核实原回合");
    expect(onFirstText).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["thread/start", "turn/start"]);
    await expect(side.send(input("new"))).resolves.toMatchObject({ text: "early reply" });
    expect(onFirstText).toHaveBeenCalledExactlyOnceWith(threadId, "fresh", expect.any(Number));
    expect(calls).toEqual(["thread/start", "turn/start", "thread/resume", "turn/start"]);
  } finally {
    await side.close();
  }
});

test("closed side tabs release capacity and recent detached conversations resume their own thread", async () => {
  let nextThread = 0;
  const close = vi.fn(async () => {});
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async ({ onNotification }) => {
      let threadId: string;
      return {
        close,
        async request(method, params) {
          if (method === "thread/start" || method === "thread/resume") {
            threadId =
              method === "thread/start"
                ? `engine-${++nextThread}`
                : (params as { threadId: string }).threadId;
            const receipt = readOnlyReceipt(threadId, project);
            return { ...receipt, thread: { ...receipt.thread, turns: [] } };
          }
          if (method !== "turn/start") throw new Error(method);
          const turn = { id: "turn", status: "completed" };
          onNotification({ method: "turn/completed", params: { threadId, turn } });
          return { turn };
        },
      };
    });
  const side = createSideChat();
  const send = (conversationId: string, expectedThreadId: string | null = null) =>
    side.send({ ...input("fixture"), conversationId, expectedThreadId });
  try {
    await expect(send("kept-open")).resolves.toMatchObject({ threadId: "engine-1" });
    for (let i = 0; i < 24; i++) {
      await expect(send(`closed-${i}`)).resolves.toMatchObject({ threadId: `engine-${i + 2}` });
      await side.detach(project, `closed-${i}`);
    }
    expect(close).toHaveBeenCalledTimes(24);
    await expect(send("closed-0", "engine-2")).rejects.toThrow("已切换");
    await expect(send("closed-23", "engine-25")).resolves.toMatchObject({ threadId: "engine-25" });
    await expect(send("kept-open", "engine-1")).resolves.toMatchObject({ threadId: "engine-1" });
    expect(nextThread).toBe(25);
  } finally {
    await side.close();
  }
});

test("oversized snapshots, delta streams and item floods have bounded previews", () => {
  const reply = collectReply();
  for (let i = 0; i < 120; i++) reply.update(`id-${i}`, String(i), false);
  expect(reply.text()).not.toContain("119");
  expect(reply.text()).toContain("已截断");
  for (const append of [false, true]) {
    reply.update("id-1", "界".repeat(SIDE_CHAT_REPLY_LIMIT * 2), append);
    expect(reply.text().length).toBeLessThanOrEqual(SIDE_CHAT_REPLY_LIMIT);
    expect(reply.text()).toContain("已截断");
  }
});

test("reset cancels a running turn without waiting for a provider reply", async () => {
  const started = Promise.withResolvers<void>();
  const close = vi.fn(async () => {});
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementationOnce(async (options) => {
      options.signal?.addEventListener("abort", () => options.onDisconnect(new Error("cancelled")));
      return {
        close,
        async request(method) {
          if (method === "thread/start") return readOnlyReceipt("side", project);
          started.resolve();
          return { turn: { id: "running" } };
        },
      };
    });
  const side = createSideChat();
  const cancelled = expect(side.send(input("long running"))).rejects.toThrow("cancelled");
  await started.promise;
  expect(side.busy()).toBe(true);
  await side.reset();
  await cancelled;
  expect(side.busy()).toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
});

test("coalesces snapshots while the real turn adapter is waiting for completion", async () => {
  const started = Promise.withResolvers<void>();
  const notify = () => vi.mocked(openAppServer).mock.calls[0][0].onNotification;
  vi.mocked(openAppServer)
    .mockReset()
    .mockImplementation(async () => ({
      close: async () => {},
      async request(method) {
        if (method === "thread/start") return readOnlyReceipt("side", project);
        if (method !== "turn/start") throw new Error(method);
        started.resolve();
        return { turn: { id: "t" } };
      },
    }));
  const onProgress = vi.fn();
  const side = createSideChat({ onProgress });
  const result = side.send({ ...input("one"), requestId: "s1" });
  await started.promise;
  for (const delta of ["a", "b", "c"])
    notify()({
      method: "item/agentMessage/delta",
      params: { threadId: "side", turnId: "t", itemId: "item", delta },
    });
  await vi.waitFor(() => expect(onProgress).toHaveBeenCalledTimes(2));
  expect(onProgress.mock.calls.map(([m]) => m.text)).toEqual(["a", "abc"]);
  notify()({
    method: "item/completed",
    params: {
      threadId: "side",
      turnId: "t",
      item: { type: "agentMessage", id: "item", text: "ABC" },
    },
  });
  notify()({
    method: "turn/completed",
    params: { threadId: "side", turn: { id: "t", status: "completed" } },
  });
  await expect(result).resolves.toMatchObject({ text: "ABC" });
  await side.close();
});
