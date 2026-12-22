import { createComputerTurn, computerToolSpecs } from "@host/workspace/turns/computerTurn.ts";
import { unavailableDesktopTool } from "@host/codex/turns/desktopToolProtocol.ts";
import { DesktopToolError } from "@host/platform/toolContract.ts";
import type { AuthorizeComputerAction } from "@host/tools/computer/windowRequest.ts";
import { expect, test, vi } from "vite-plus/test";
import { join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setImmediate } from "node:timers/promises";
import { openConversation } from "@host/codex/client/conversation.ts";
import { openAppServer, type Packet } from "@host/codex/client/appServer.ts";
import { createArtifactReceipts } from "@host/codex/turns/artifactReceipts.ts";
import { readProjectThreadHistory } from "@host/codex/threads/projectThreads.ts";
import { readHistory } from "@host/codex/threads/history.ts";
import type { SendPolicy } from "@host/codex/threads/threadPolicy.ts";
import { conversationInstructions } from "@host/workspace/turns/conversationInstructions.ts";
import { readOnlyReceipt } from "../../../fixtures/readOnlyReceipt.ts";

vi.mock("@host/codex/client/appServer.ts", () => ({ openAppServer: vi.fn() }));

const threadId = "12345678-1234-7123-8123-123456789abc";
const turnId = "turn";
const itemId = "question-item";
const workspace = resolve(".");
const presets = {
  data: [{ mode: "plan", model: null, reasoning_effort: "medium" }, { mode: "default" }],
};

async function openFixture({
  computer = false,
  computerCall = (async () => ({
    ok: true,
  })) as import("@host/platform/toolContract.ts").DesktopTools["call"],
  resume = false,
  savedTurns = [] as unknown[],
  artifactReceipts = undefined as ReturnType<typeof createArtifactReceipts> | undefined,
  discovery = presets,
  model = "receipt-model",
  defaultQuestions = undefined as boolean | undefined,
  mode = "read-only" as SendPolicy,
} = {}) {
  const onEvent = vi.fn();
  let callbacks!: Parameters<typeof openAppServer>[0];
  let start = () => Promise.resolve({ turn: { id: turnId } });
  const request = vi.fn(async (method: string, _params: unknown) => {
    if (method === "thread/start" || method === "thread/resume") {
      const receipt = readOnlyReceipt(threadId, workspace);
      return {
        ...receipt,
        ...(mode === "full-access" && { sandbox: { type: "dangerFullAccess" } }),
        ...((mode === "request-approval" || mode === "auto-review") && {
          approvalPolicy: "on-request",
          approvalsReviewer: mode === "auto-review" ? "auto_review" : "user",
          sandbox: {
            type: "workspaceWrite",
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
        }),
        model,
        reasoningEffort: "low",
        ...(resume
          ? {
              thread: { ...receipt.thread, turns: savedTurns },
              collaborationMode: { mode: "plan" },
            }
          : {}),
      };
    }
    if (method === "collaborationMode/list") return discovery;
    if (method === "turn/start") return start();
    if (method === "turn/interrupt") return {};
    throw new Error(method);
  });
  vi.mocked(openAppServer).mockImplementationOnce(async (options) => {
    callbacks = options;
    return { request, close: async () => {} };
  });
  const conversation = await openConversation({
    workspace,
    mode,
    onEvent,
    artifactReceipts,
    instructions: conversationInstructions,
    ...(computer && {
      computerSelected: () => true,
      computerTool: { specs: computerToolSpecs, call: computerCall },
    }),
    enableFileApprovals: true,
    ...(defaultQuestions !== undefined && { enableDefaultQuestions: () => defaultQuestions }),
    ...(resume ? { resumeThreadId: threadId } : {}),
  });
  return {
    conversation,
    onEvent,
    request,
    callbacks,
    startWith(next: typeof start) {
      start = next;
    },
  };
}

const yesNo = {
  id: "choice",
  header: "Question",
  question: "Use the scoped option?",
  isOther: false,
  isSecret: false,
  options: [{ label: "Yes", description: "This option" }],
};
function question(questions: unknown = [yesNo], overrides: Packet["params"] = {}): Packet {
  return {
    method: "item/tool/requestUserInput",
    id: "engine-id",
    params: {
      threadId,
      turnId,
      itemId,
      questions,
      isBlocking: true,
      ...overrides,
    },
  };
}
function finish(callbacks: Parameters<typeof openAppServer>[0], status = "completed") {
  callbacks.onNotification({
    method: "turn/completed",
    params: { threadId, turn: { id: turnId, status } },
  });
}

test("ordinary turns answer nonblocking and legacy free-text questions without changing turn settings", async () => {
  const f = await openFixture({ defaultQuestions: true });
  const send = f.conversation.sendMessage("ordinary");
  await vi.waitFor(() => expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn"));
  expect(f.request).toHaveBeenLastCalledWith("turn/start", {
    threadId,
    input: [{ type: "text", text: "ordinary", text_elements: [] }],
    additionalContext: {
      "codexbun-clarify": { kind: "application", value: expect.stringContaining("call clarify") },
    },
  });

  for (const packet of [
    question([yesNo], { threadId: "foreign" }),
    question([yesNo], { turnId: "finished" }),
    question([yesNo], { isBlocking: "false" }),
    question([yesNo, { ...yesNo, id: "secret", isSecret: true }], { isBlocking: false }),
  ]) {
    const reply = vi.fn(() => true);
    f.callbacks.onUserInput!(packet, reply);
    expect(reply).toHaveBeenCalledExactlyOnceWith();
  }
  expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn");

  const optionsReply = vi.fn(() => true);
  f.callbacks.onUserInput!(question([yesNo], { isBlocking: false }), optionsReply);
  const choice = f.onEvent.mock.lastCall![0];
  expect(choice).toMatchObject({ type: "planQuestionRequested", mode: "default" });
  expect(() =>
    f.conversation.answerPlanQuestion({ ...choice, answers: { choice: "wrong" } }),
  ).toThrow();
  expect(() =>
    f.conversation.answerPlanQuestion({ ...choice, answers: { choice: ["Yes"] } }),
  ).toThrow();
  expect(() =>
    f.conversation.answerPlanQuestion({ ...choice, answers: { choice: null } }),
  ).toThrow();
  f.conversation.answerPlanQuestion({ ...choice, answers: { choice: "Yes" } });
  expect(optionsReply).toHaveBeenCalledExactlyOnceWith({ choice: { answers: ["Yes"] } });

  const textReply = vi.fn(() => true);
  f.callbacks.onUserInput!(
    question([{ ...yesNo, options: null }], { isBlocking: undefined }),
    textReply,
  );
  const freeText = f.onEvent.mock.lastCall![0];
  expect(freeText).toMatchObject({ questions: [{ options: [], allowOther: true }] });
  f.conversation.answerPlanQuestion({ ...freeText, answers: { choice: "Only this scope" } });
  expect(textReply).toHaveBeenCalledExactlyOnceWith({ choice: { answers: ["Only this scope"] } });

  const unresolved = vi.fn(() => true);
  f.callbacks.onUserInput!(question([yesNo], { isBlocking: false }), unresolved);
  const pending = f.onEvent.mock.lastCall![0];
  finish(f.callbacks);
  await send;
  expect(unresolved).toHaveBeenCalledExactlyOnceWith();
  expect(() =>
    f.conversation.answerPlanQuestion({ ...pending, answers: { choice: "Yes" } }),
  ).toThrow();
  await f.conversation.close();
});

test("restores only submitted Codex answers after a restart, once per item and only in its history scope", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codexbun-answered-question-"));
  const database = join(directory, "receipts.sqlite");
  const f = await openFixture({
    defaultQuestions: true,
    artifactReceipts: createArtifactReceipts(database),
  });
  try {
    const send = f.conversation.sendMessage("ordinary");
    void send.catch(() => {}); // Closing a failed fixture can reject the unfinished send.
    await vi.waitFor(() => expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn"));
    const prompts = [yesNo, { ...yesNo, id: "scope", question: "Which scope?", options: null }];
    const expected = {
      itemId,
      questions: [
        { question: yesNo.question, answer: "Yes" },
        { question: "Which scope?", answer: "This project only" },
      ],
    };
    const answer = (packet: Packet, delivered: boolean, scope = "This project only") => {
      const reply = vi.fn(() => delivered);
      f.callbacks.onUserInput!(packet, reply);
      const card = f.onEvent.mock.lastCall![0];
      const submit = () =>
        f.conversation.answerPlanQuestion({ ...card, answers: { scope, choice: "Yes" } });
      if (delivered) submit();
      else expect(submit).toThrow("问题已失效");
      return f.onEvent.mock.lastCall![0];
    };
    expect(answer(question(prompts), true)).toMatchObject({
      type: "planQuestionClosed",
      answered: expected,
    });
    answer({ ...question(prompts), id: "retry" }, true, "Duplicate delivery");
    const failed = answer({ ...question(prompts, { itemId: "failed" }), id: "failed" }, false);
    expect(failed.type).toBe("planQuestionClosed");
    expect(failed).not.toHaveProperty("answered");
    const secretReply = vi.fn(() => true);
    f.callbacks.onUserInput!(
      question([{ ...yesNo, isSecret: true }], { itemId: "secret" }),
      secretReply,
    );
    expect(secretReply).toHaveBeenCalledExactlyOnceWith();
    f.callbacks.onUserInput!(
      question(prompts, { itemId: "canceled" }),
      vi.fn(() => true),
    );
    finish(f.callbacks);
    await send;
    expect(
      f.onEvent.mock.calls
        .map(([event]) => event)
        .find((event) => event.type === "planQuestionClosed" && event.itemId === "canceled"),
    ).not.toHaveProperty("answered");
    await setImmediate();

    const restarted = createArtifactReceipts(database);
    const savedTurns = [turnId, "different-turn"].map((id) => ({
      id,
      status: "completed",
      items: [],
    }));
    const resumed = await openFixture({ resume: true, savedTurns, artifactReceipts: restarted });
    try {
      expect(resumed.conversation.history[0].answeredQuestions).toEqual([expected]);
      expect(resumed.conversation.history[0].events).toEqual([]);
      expect(resumed.conversation.history[1]).not.toHaveProperty("answeredQuestions");
    } finally {
      await resumed.conversation.close();
    }
    vi.mocked(openAppServer).mockResolvedValueOnce({
      request: vi.fn(async () => ({
        thread: {
          id: threadId,
          cwd: workspace,
          archived: false,
          ephemeral: false,
          turns: savedTurns,
        },
      })),
      close: async () => {},
    });
    const projectHistory = await readProjectThreadHistory(
      workspace,
      undefined,
      new AbortController().signal,
      threadId,
      true,
      [],
      restarted,
    );
    expect(projectHistory[0].answeredQuestions).toEqual([expected]);
    expect(projectHistory[1]).not.toHaveProperty("answeredQuestions");
    expect(
      readHistory(threadId, savedTurns, { workspace: directory, artifactReceipts: restarted })[0],
    ).not.toHaveProperty("answeredQuestions");
    expect(
      readHistory("different-thread", savedTurns, { workspace, artifactReceipts: restarted })[0],
    ).not.toHaveProperty("answeredQuestions");
  } finally {
    await f.conversation.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("ordinary questions stay unavailable without an owning desktop main-chat consumer", async () => {
  const f = await openFixture();
  const send = f.conversation.sendMessage("ordinary");
  await vi.waitFor(() => expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn"));
  const reply = vi.fn(() => true);
  f.callbacks.onUserInput!(question([yesNo], { isBlocking: false }), reply);
  expect(reply).toHaveBeenCalledExactlyOnceWith();
  expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn");
  finish(f.callbacks);
  await send;
  await f.conversation.close();
});

test.each(["read-only", "request-approval", "auto-review", "full-access"] as const)(
  "entering and leaving Plan preserves the %s thread policy",
  async (mode) => {
    const f = await openFixture({ mode });
    const policy = f.request.mock.calls.find(([method]) => method === "thread/start")?.[1];
    expect(policy).toMatchObject({
      sandbox: {
        "read-only": "read-only",
        "full-access": "danger-full-access",
        "request-approval": "workspace-write",
        "auto-review": "workspace-write",
      }[mode],
      approvalPolicy:
        mode === "request-approval" || mode === "auto-review" ? "on-request" : "never",
      approvalsReviewer: mode === "auto-review" ? "auto_review" : "user",
    });
    const plan = f.conversation.sendMessage("investigate", [], { collaborationMode: "plan" });
    await vi.waitFor(() => expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn"));
    if (mode === "request-approval") {
      const reply = vi.fn();
      const params = {
        threadId,
        turnId,
        itemId: "investigate",
        command: "git status",
        cwd: workspace,
        kind: "command",
        environmentId: "local",
        startedAtMs: 1,
        availableDecisions: ["accept", "cancel"],
      };
      f.callbacks.onCommandApproval!(
        { method: "item/commandExecution/requestApproval", params },
        reply,
        new AbortController().signal,
      );
      await vi.waitFor(() =>
        expect(f.onEvent.mock.lastCall?.[0].type).toBe("commandApprovalRequested"),
      );
      const approval = f.onEvent.mock.lastCall![0];
      f.conversation.decideCommandApproval({ ...approval, decision: "decline" });
      await vi.waitFor(() => expect(reply).toHaveBeenCalledExactlyOnceWith("decline"));
    }
    finish(f.callbacks);
    await plan;
    f.startWith(async () => {
      finish(f.callbacks);
      return { turn: { id: turnId } };
    });
    await f.conversation.sendMessage("ordinary");
    expect(
      f.request.mock.calls
        .filter(([method]) => method === "turn/start")
        .map(([, params]) => params),
    ).toEqual(
      (["plan", "default"] as const).map((mode) => ({
        threadId,
        input: [
          { type: "text", text: mode === "plan" ? "investigate" : "ordinary", text_elements: [] },
        ],
        collaborationMode: {
          mode,
          settings: {
            model: "receipt-model",
            reasoning_effort: mode === "plan" ? "medium" : "low",
            developer_instructions: null,
          },
        },
      })),
    );
    expect(f.request.mock.calls.filter(([method]) => method.startsWith("thread/"))).toHaveLength(1);
    await f.conversation.close();
  },
);

test("Plan validates discovery, preserves input, and answers early questions only after turn ownership is known", async () => {
  const f = await openFixture();
  const ack = Promise.withResolvers<{ turn: { id: string } }>();
  const reply = vi.fn(() => true);
  const foreignReply = vi.fn(() => true);
  const secretReply = vi.fn(() => true);
  f.startWith(() => {
    f.callbacks.onUserInput!(
      question([yesNo, { ...yesNo, isSecret: true, id: "secret" }]),
      secretReply,
    );
    f.callbacks.onUserInput!(question([yesNo], { turnId: "foreign" }), foreignReply);
    f.callbacks.onUserInput!(question(), reply);
    return ack.promise;
  });
  const send = f.conversation.sendMessage("A plan, please", [], { collaborationMode: "plan" });
  await vi.waitFor(() => expect(secretReply).toHaveBeenCalledExactlyOnceWith());
  expect(f.onEvent.mock.calls.map(([e]) => e.type)).toEqual(["thread"]);
  expect(f.request).toHaveBeenCalledWith("turn/start", {
    threadId,
    input: [{ type: "text", text: "A plan, please", text_elements: [] }],
    collaborationMode: {
      mode: "plan",
      settings: {
        model: "receipt-model",
        reasoning_effort: "medium",
        developer_instructions: null,
      },
    },
  });
  ack.resolve({ turn: { id: turnId } });
  await vi.waitFor(() => expect(f.onEvent).toHaveBeenCalledTimes(3));
  expect(foreignReply).toHaveBeenCalledExactlyOnceWith();
  const prompt = f.onEvent.mock.calls[2]![0];
  expect(prompt).toMatchObject({ type: "planQuestionRequested", threadId, turnId, itemId });
  const ref = {
    workspacePath: workspace,
    requestId: "request",
    threadId,
    turnId,
    itemId,
    questionKey: prompt.questionKey,
  };
  expect(() =>
    f.conversation.answerPlanQuestion({ ...ref, itemId: "wrong", answers: { choice: "Yes" } }),
  ).toThrow();
  expect(() =>
    f.conversation.answerPlanQuestion({ ...ref, answers: { choice: "tampered" } }),
  ).toThrow();
  expect(reply).not.toHaveBeenCalled();
  f.conversation.answerPlanQuestion({ ...ref, answers: { choice: "Yes" } });
  expect(reply).toHaveBeenCalledExactlyOnceWith({ choice: { answers: ["Yes"] } });
  expect(f.onEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "planQuestionClosed",
      answered: { itemId, questions: [{ question: yesNo.question, answer: "Yes" }] },
    }),
  );
  expect(() => f.conversation.answerPlanQuestion({ ...ref, answers: { choice: "Yes" } })).toThrow();
  const approval = vi.fn();
  f.callbacks.onFileApproval!(
    { method: "item/fileChange/requestApproval", params: { threadId, turnId, itemId } },
    approval,
  );
  expect(approval).toHaveBeenCalledExactlyOnceWith("decline");
  f.callbacks.onNotification({
    method: "item/plan/delta",
    params: { threadId, turnId, itemId: "plan", delta: "draft" },
  });
  f.callbacks.onNotification({
    method: "item/completed",
    params: { threadId, turnId, item: { id: "plan", type: "plan", text: "final" } },
  });
  expect(f.onEvent.mock.calls.slice(-2).map(([e]) => [e.type, e.text])).toEqual([
    ["planDelta", "draft"],
    ["plan", "final"],
  ]);
  finish(f.callbacks);
  await send;

  f.startWith(async () => {
    finish(f.callbacks);
    return { turn: { id: turnId } };
  });
  await f.conversation.sendMessage("ordinary");
  expect(f.request).toHaveBeenLastCalledWith(
    "turn/start",
    expect.objectContaining({
      collaborationMode: {
        mode: "default",
        settings: { model: "receipt-model", reasoning_effort: "low", developer_instructions: null },
      },
    }),
  );
  await f.conversation.close();
});

test("unsupported Plan or missing concrete model does not send; resume from Plan explicitly requests Default", async () => {
  for (const config of [
    { discovery: { data: [{ mode: "plan", model: null, reasoning_effort: "medium" }] } },
    { model: " " },
  ]) {
    const f = await openFixture(config);
    await expect(
      f.conversation.sendMessage("not sent", undefined, { collaborationMode: "plan" }),
    ).rejects.toThrow();
    expect(f.request.mock.calls.some(([method]) => method === "turn/start")).toBe(false);
    await f.conversation.close();
  }
  const resumed = await openFixture({ resume: true });
  resumed.startWith(async () => {
    finish(resumed.callbacks);
    return { turn: { id: turnId } };
  });
  await resumed.conversation.sendMessage("ordinary", undefined, {
    model: "selected",
    effort: "high",
  });
  expect(resumed.request).toHaveBeenLastCalledWith(
    "turn/start",
    expect.objectContaining({
      collaborationMode: {
        mode: "default",
        settings: { model: "selected", reasoning_effort: "high", developer_instructions: null },
      },
    }),
  );
  await resumed.conversation.close();
});

test.each([
  { resume: true, defaultQuestions: true, plan: false, fallback: true },
  { resume: true, defaultQuestions: false, plan: false, fallback: false },
  { resume: true, defaultQuestions: true, plan: true, fallback: false },
  { resume: false, defaultQuestions: true, plan: false, fallback: false },
])(
  "only an interactive ordinary resumed turn gets the chat-question fallback (%o)",
  async (row) => {
    const f = await openFixture(row);
    try {
      f.startWith(async () => {
        finish(f.callbacks);
        return { turn: { id: turnId } };
      });
      await f.conversation.sendMessage(
        "Check the scope",
        [],
        row.plan ? { collaborationMode: "plan" } : undefined,
      );
      const start = f.request.mock.calls.find(([method]) => method === "turn/start")?.[1];
      expect(start).toBeDefined();
      if (row.fallback) {
        expect(f.request.mock.calls[0]).toMatchObject(["thread/resume", { threadId }]);
        expect(f.request.mock.calls[0]?.[1]).not.toHaveProperty("dynamicTools");
        expect(start).toMatchObject({
          additionalContext: {
            "codexbun-clarify": {
              kind: "application",
              value: expect.stringContaining(
                "ask in chat only when no question interface is available",
              ),
            },
          },
        });
        expect(JSON.stringify(start)).toContain(
          "If the user cancels or skips, do not ask again through another channel",
        );
      } else {
        expect(JSON.stringify(start)).not.toContain("ask in chat");
      }
    } finally {
      await f.conversation.close();
    }
  },
);

test("interruption closes a blocking question and history only restores plan text", async () => {
  const f = await openFixture();
  const send = f.conversation.sendMessage("plan", undefined, { collaborationMode: "plan" });
  await vi.waitFor(() =>
    expect(f.onEvent).toHaveBeenLastCalledWith({
      type: "turn",
      threadId,
      turnId,
      modelDisplay: { model: "receipt-model", effort: "low" },
    }),
  );
  const reply = vi.fn(() => true);
  f.callbacks.onUserInput!(question(), reply);
  const prompt = f.onEvent.mock.lastCall![0];
  await f.conversation.interruptTurn({ threadId, turnId });
  expect(reply).toHaveBeenCalledExactlyOnceWith();
  expect(() =>
    f.conversation.answerPlanQuestion({ ...prompt, answers: { choice: "Yes" } }),
  ).toThrow();
  finish(f.callbacks, "interrupted");
  await send;
  await f.conversation.close();
  expect(
    readHistory(threadId, [
      {
        id: turnId,
        status: "completed",
        items: [
          { id: "historical-question", type: "toolRequestUserInput", questions: [yesNo] },
          { id: "produced-plan", type: "plan", text: "planned" },
        ],
      },
    ])[0]?.events,
  ).toEqual([{ type: "plan", threadId, turnId, itemId: "produced-plan", text: "planned" }]);
});

test.each(["plan", "review"])(
  "%s forwards selected Computer and the original prompt",
  async (kind) => {
    const f = await openFixture({
      computer: true,
      mode: kind === "review" ? "read-only" : "request-approval",
    });
    try {
      const send = f.conversation.sendMessage(
        "inspect @Computer now",
        [],
        kind === "review"
          ? { review: { type: "uncommittedChanges" } }
          : { collaborationMode: "plan" },
      );
      await vi.waitFor(() => expect(f.onEvent.mock.lastCall?.[0].type).toBe("turn"));
      const [, threadParams] = f.request.mock.calls.find(([method]) => method === "thread/start")!;
      expect(threadParams).toMatchObject({
        dynamicTools: [{ name: "computer_use" }, { name: "browser_exec" }],
      });
      const params = f.request.mock.calls.find(([method]) => method === "turn/start")![1];
      expect(JSON.stringify(params)).toContain("inspect @Computer now");
      expect(JSON.stringify(params)).toContain("Plan and review may only observe.");
      expect(JSON.stringify(params)).toContain(
        kind === "review" ? "uncommittedChanges" : "collaborationMode",
      );
      for (const [tool, surface, allowed] of [
        ["computer_use", "native", true],
        ["browser_exec", "chrome", true],
        ["browser_exec", "user", true],
        ["daily_browser", "legacy", false],
        ["computer_step", "native", false],
      ] as const) {
        await expect(
          f.callbacks.onDesktopToolCall!(
            {
              threadId,
              turnId,
              callId: surface === "native" ? tool : surface,
              tool,
              arguments:
                surface === "native"
                  ? { action: "list_apps" }
                  : surface === "user"
                    ? { profile: "user", actions: [{ action: "shared_metadata" }] }
                    : { actions: [{ action: "page_info" }] },
            },
            new AbortController().signal,
          ),
        ).resolves.toMatchObject({ success: allowed });
      }
      finish(f.callbacks);
      await send;
    } finally {
      await f.conversation.close();
    }
  },
);

test("a clarify answer does not replace Computer action approval in the same turn", async () => {
  const authorize = vi.fn<AuthorizeComputerAction>();
  const gate = Promise.withResolvers<void>();
  authorize.mockImplementationOnce(() => gate.promise);
  const resolveDriver = vi.fn(async () => "unused");
  const computer = createComputerTurn({
    runtime: { resolveDriver, exclusive: (signal, run) => run(signal) },
    direct: (_, signal, run) => run(authorize, signal),
  });
  const f = await openFixture({
    computer: true,
    defaultQuestions: true,
    mode: "request-approval",
    computerCall: (request, signal) => computer.step(request, signal),
  });
  const invoke = (callId: string, tool: string, args: object) =>
    f.callbacks.onDesktopToolCall!(
      { threadId, turnId, callId, tool, arguments: args },
      new AbortController().signal,
    );
  try {
    const sending = f.conversation.sendMessage("@Computer open the editor I use for notes");
    await vi.waitFor(() =>
      expect(f.onEvent.mock.lastCall?.[0]).toMatchObject({ type: "turn", turnId }),
    );
    const asking = invoke("which-editor", "clarify", {
      questions: [
        {
          question: "Which editor should I open?",
          choices: ["Notepad", "WordPad"],
          placeholder: "Name of your notes editor",
        },
      ],
    });
    await vi.waitFor(() =>
      expect(f.onEvent.mock.lastCall?.[0]).toMatchObject({ type: "planQuestionRequested", turnId }),
    );
    const card = f.onEvent.mock.lastCall![0];
    expect(card.questions).toMatchObject([
      {
        options: [{ label: "Notepad" }, { label: "WordPad" }],
        allowOther: true,
        placeholder: "Name of your notes editor",
      },
    ]);
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveDriver).not.toHaveBeenCalled();
    f.conversation.answerPlanQuestion({
      ...card,
      answers: { [card.questions[0].id]: "My Notes Editor" },
    });
    const reply = await asking;
    expect(reply.success).toBe(true);
    expect(JSON.parse(reply.contentItems[0].text)).toMatchObject({
      outcome: "submitted",
      responses: [{ user_response: "My Notes Editor" }],
    });
    const opening = invoke("open-editor", "computer_use", {
      action: "launch_app",
      app: "My Notes Editor",
    });
    await vi.waitFor(() =>
      expect(authorize).toHaveBeenCalledWith(
        expect.objectContaining({
          oneShot: true,
          approval: expect.objectContaining({
            target: "Windows · My Notes Editor",
            scopes: ["once"],
            capabilities: ["launch", "discover-apps"],
          }),
        }),
        expect.any(AbortSignal),
      ),
    );
    expect(resolveDriver).not.toHaveBeenCalled();
    gate.reject(new DesktopToolError("declined"));
    expect(await opening).toMatchObject({ success: false });
    expect(
      await invoke("try-again", "computer_use", { action: "launch_app", app: "Notepad" }),
    ).toMatchObject({ success: false });
    expect(authorize).toHaveBeenCalledOnce();
    expect(resolveDriver).not.toHaveBeenCalled();
    expect(f.request.mock.calls.filter(([method]) => method === "turn/start")).toHaveLength(1);
    finish(f.callbacks);
    await sending;
  } finally {
    gate.resolve();
    computer.close();
    await f.conversation.close();
  }
});

test("ordinary chat returns all five long clarify answers and closes pending cards with the turn", async () => {
  const f = await openFixture({ defaultQuestions: true });
  const prompts = Array.from({ length: 5 }, (_, i) => `${i}${"范围".repeat(2048).slice(1)}`);
  const answers = Array.from({ length: 5 }, (_, i) => `${i}${"答案".repeat(2048).slice(1)}`);
  const invoke = (callId: string, expectedTurn = turnId) =>
    f.callbacks.onDesktopToolCall!(
      {
        threadId,
        turnId: expectedTurn,
        callId,
        tool: "clarify",
        arguments: { questions: prompts.map((question) => ({ question })) },
      },
      new AbortController().signal,
    );
  const pending = () => f.onEvent.mock.lastCall?.[0];
  try {
    const sending = f.conversation.sendMessage("Use my scope and preferences");
    await vi.waitFor(() => expect(pending()?.type).toBe("turn"));
    expect(f.request).toHaveBeenCalledWith(
      "thread/start",
      expect.objectContaining({ dynamicTools: [expect.objectContaining({ name: "clarify" })] }),
    );
    expect(f.request).toHaveBeenCalledWith(
      "turn/start",
      expect.objectContaining({
        additionalContext: {
          "codexbun-clarify": {
            kind: "application",
            value: expect.stringContaining("call clarify"),
          },
        },
      }),
    );
    expect(await invoke("old", "last-turn")).toEqual(unavailableDesktopTool);
    const asking = invoke("five");
    const replay = invoke("five");
    await vi.waitFor(() => expect(pending()?.type).toBe("planQuestionRequested"));
    const card = pending()!;
    expect(card.questions.map(({ question }: { question: string }) => question)).toEqual(prompts);
    const wireItem = {
      id: "raw-clarify",
      type: "dynamicToolCall",
      namespace: null,
      tool: "clarify",
      arguments: { questions: prompts },
      contentItems: [{ type: "inputText", text: answers[0] }],
    };
    f.callbacks.onNotification({
      method: "item/completed",
      params: { threadId, turnId, item: wireItem },
    });
    expect(f.onEvent.mock.calls.some(([event]) => event.type === "toolDetail")).toBe(false);
    expect(
      readHistory(threadId, [{ id: turnId, status: "completed", items: [wireItem] }])[0].events,
    ).toEqual([]);
    f.conversation.answerPlanQuestion({
      ...card,
      answers: Object.fromEntries(
        card.questions.map(({ id }: { id: string }, i: number) => [id, answers[i]]),
      ),
    });
    const reply = await asking;
    expect(await replay).toEqual(reply);
    expect(reply.success).toBe(true);
    expect(JSON.parse(reply.contentItems[0].text)).toMatchObject({
      outcome: "submitted",
      responses: answers.map((user_response) => ({ user_response })),
    });
    const abandoned = invoke("pending");
    await vi.waitFor(() => expect(pending()?.type).toBe("planQuestionRequested"));
    const closedCard = pending()!;
    finish(f.callbacks);
    await sending;
    expect(await abandoned).toEqual(unavailableDesktopTool);
    expect(() => f.conversation.answerPlanQuestion({ ...closedCard, answers: {} })).toThrow();
  } finally {
    await f.conversation.close();
  }
});
