import { expect, test, vi } from "vite-plus/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAnsweredQuestionReceipts } from "@host/codex/turns/answeredQuestionReceipts.ts";
import { questionAnswerVersion } from "@codexbun/mobile-protocol/chats";
import { mobileQuestions } from "@host/app/mobile/questions.ts";
import {
  createDesktopToolTurn,
  unavailableDesktopTool,
} from "@host/codex/turns/desktopToolProtocol.ts";
import { mobileAnsweredQuestion } from "@host/app/mobile/answeredQuestions.ts";
import { clarifySpec } from "@host/codex/turns/clarify.ts";
import { createPlanQuestions } from "@host/codex/turns/planMode.ts";
import type { AnswerPlanQuestion, ConversationEvent } from "@shared/conversation/conversation.ts";

const threadId = "thread";
const turnId = "turn";
const question = "Which server should this use?";
const customQuestion = "What should the report be called?";
const args = {
  questions: [
    {
      question,
      choices: ["Development", "Staging"],
      placeholder: "Enter a different server",
    },
    { question: customQuestion, placeholder: "Example: system status" },
  ],
};

function fixture() {
  const events: ConversationEvent[] = [];
  const controller = new AbortController();
  const questions = createPlanQuestions((event) => events.push(event));
  const open = (input: unknown = args) =>
    questions.clarify(threadId, turnId, input, controller.signal);
  const requested = () => events.filter((event) => event.type === "planQuestionRequested");
  const closed = () => events.filter((event) => event.type === "planQuestionClosed");
  function answer(answers: AnswerPlanQuestion["answers"], override?: Partial<AnswerPlanQuestion>) {
    const card = requested().at(-1)!;
    return questions.answer({
      workspacePath: "C:/project",
      requestId: "request",
      threadId: card.threadId,
      turnId: card.turnId,
      itemId: card.itemId,
      questionKey: card.questionKey,
      answers,
      ...override,
    });
  }
  return { controller, questions, open, requested, closed, answer };
}

const reply = { q0: "Development", q1: "API report" };

test("clarify returns ordered single answers and records one existing timeline receipt", async () => {
  expect(clarifySpec.name).toBe("clarify");
  const f = fixture();
  const result = f.open();
  expect(f.requested()).toMatchObject([
    {
      mode: "default",
      threadId,
      turnId,
      questions: [
        {
          id: "q0",
          question,
          allowOther: true,
          options: [{ label: "Development", description: "推荐" }, { label: "Staging" }],
          placeholder: "Enter a different server",
        },
        {
          id: "q1",
          question: customQuestion,
          allowOther: true,
          options: [],
          placeholder: "Example: system status",
        },
      ],
    },
  ]);
  expect(() => f.answer({ q0: "Development" })).toThrow();
  for (const ref of [
    { turnId: "other-turn" },
    { threadId: "other-thread" },
    { questionKey: "forged" },
    { itemId: "other-item" },
  ]) {
    expect(() => f.answer(reply, ref)).toThrow();
  }
  expect(f.closed()).toHaveLength(0);
  f.answer(reply);
  expect(JSON.parse(await result)).toEqual({
    outcome: "submitted",
    responses: [
      {
        status: "answered",
        question,
        choices_offered: ["Development", "Staging"],
        user_response: "Development",
      },
      {
        status: "answered",
        question: customQuestion,
        choices_offered: null,
        user_response: "API report",
      },
    ],
  });
  expect(f.closed()).toMatchObject([
    {
      answered: {
        questions: [
          { question, answer: reply.q0 },
          { question: customQuestion, answer: reply.q1 },
        ],
      },
    },
  ]);
  expect(() => f.answer(reply)).toThrow();
  expect(f.closed()).toHaveLength(1);
});

test.each([
  { questions: [] },
  { questions: Array.from({ length: 6 }, () => ({ question })) },
  { questions: [{ question: 42 }] },
  { questions: [{ question: "  " }] },
  { questions: [{ question, choices: ["1", "2", "3", "4", "5"] }] },
  { questions: [{ question, choices: ["One", " One "] }] },
  { questions: [{ question, choices: ["  "] }] },
  { questions: [{ question, placeholder: "unsafe\nline" }] },
  { questions: [{ question, multi_select: true }] },
  { questions: [{ question, multi_select: "yes", choices: ["One"] }] },
  { questions: [{ question, isSecret: true }] },
])("rejects an invalid clarify form before displaying cards: %o", async (input) => {
  const f = fixture();
  await expect(f.open(input)).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(f.requested()).toHaveLength(0);
  expect(f.closed()).toHaveLength(0);
});

test("clarify distinguishes selected options and custom text from a skipped or missing answer", async () => {
  const f = fixture();
  const result = f.open({
    questions: [{ ...args.questions[0], multi_select: true }, args.questions[1]],
  });
  expect(f.requested()[0].questions).toMatchObject([
    { multiSelect: true, allowSkip: true },
    { allowSkip: true },
  ]);
  const invalidAnswers: AnswerPlanQuestion["answers"][] = [
    { q0: ["Development"] },
    { q0: "Development", q1: null },
    { q0: [], q1: null },
    { q0: ["Development", " Development "], q1: null },
    { q0: ["Development", "Custom A", "Custom B"], q1: null },
    { q0: ["Development"], q1: ["API Report"] },
  ];
  for (const invalid of invalidAnswers) expect(() => f.answer(invalid)).toThrow();
  const selected = ["Development", "Staging", "Local preview"];
  f.answer({ q0: selected, q1: null });
  expect(JSON.parse(await result)).toMatchObject({
    outcome: "submitted",
    responses: [
      { question, status: "answered", user_response: selected },
      { question: customQuestion, status: "skipped", user_response: null },
    ],
  });
  expect(f.closed()).toMatchObject([
    {
      answered: {
        questions: [
          { question, answer: selected },
          { question: customQuestion, answer: null },
        ],
      },
    },
  ]);
});

test("keeps separate answers and explicit skips when receipts reopen and project to mobile history", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codexbun-clarify-receipt-"));
  const database = join(directory, "receipts.sqlite");
  const workspace = "C:/project";
  const f = fixture();
  try {
    const result = f.open({
      questions: [{ ...args.questions[0], multi_select: true }, args.questions[1]],
    });
    const selections = ["Staging", "Local preview"];
    f.answer({ q0: selections, q1: null });
    await result;
    const saved = f.closed()[0].answered!;
    const store = createAnsweredQuestionReceipts(database);
    store.remember(workspace, threadId, turnId, saved);
    const escaped = (label: string, length: number) => label.padEnd(length, "\u0000");
    const maximum = f.open({
      questions: Array.from({ length: 5 }, (_, index) => ({
        question: escaped(`Question ${index}`, 4096),
        choices: Array.from({ length: 4 }, (_, choice) => escaped(`Choice ${choice}`, 256)),
        multi_select: true,
      })),
    });
    const maximumAnswers = Array.from({ length: 5 }, () => [
      ...Array.from({ length: 4 }, (_, choice) => escaped(`Choice ${choice}`, 256)),
      escaped("Custom answer", 4096),
    ]);
    f.answer(Object.fromEntries(maximumAnswers.map((answer, index) => [`q${index}`, answer])));
    await maximum;
    const large = f.closed()[1].answered!;
    expect(Buffer.byteLength(JSON.stringify(large.questions))).toBeGreaterThan(256 * 1024);
    store.remember(workspace, threadId, "max-turn", large);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const restored = createAnsweredQuestionReceipts(database).read(
      workspace,
      threadId,
      new Set([turnId, "max-turn"]),
    );
    expect(restored.get(turnId)).toEqual([saved]);
    expect(restored.get("max-turn")).toEqual([large]);
    expect(mobileAnsweredQuestion(threadId, turnId, restored.get(turnId)![0])).toMatchObject({
      answeredQuestion: [
        { question, answer: "Staging\nLocal preview" },
        { question: customQuestion, answer: "已跳过" },
      ],
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("supports five questions and accepts custom text when choices are offered", async () => {
  const f = fixture();
  const input = {
    questions: Array.from({ length: 5 }, (_, i) => ({
      question: `Question ${i}`,
      choices: ["Standard"],
      multi_select: false,
    })),
  };
  const result = f.open(input);
  const answers = Object.fromEntries(
    input.questions.map(({ question }, i) => [`q${i}`, `Custom answer to ${question}`]),
  );
  f.answer(answers);
  expect(
    JSON.parse(await result).responses.map(
      ({ user_response }: { user_response: string }) => user_response,
    ),
  ).toEqual(Object.values(answers));
});

test("a blocking question stays open beyond the generic desktop tool deadline", async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    const result = f.open();
    await vi.advanceTimersByTimeAsync(121_000);
    expect(f.closed()).toHaveLength(0);
    f.answer(reply);
    expect(JSON.parse(await result)).toMatchObject({ outcome: "submitted" });
  } finally {
    vi.useRealTimers();
  }
});

test.each(["abort", "turn close", "deadline"] as const)(
  "closes the card and drops late answers on %s",
  async (end) => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const result = f.open();
      if (end === "abort") f.controller.abort();
      if (end === "turn close") f.questions.clear();
      if (end === "deadline")
        f.controller.abort(new DOMException("The owner timed out", "TimeoutError"));
      expect(() => f.answer(reply)).toThrow();
      const receipt = JSON.parse(await result);
      expect(receipt).toMatchObject({
        outcome: end === "deadline" ? "timed_out" : "cancelled",
        notice: expect.any(String),
        responses: Array.from({ length: 2 }, () => ({ status: "unanswered", user_response: null })),
      });
      expect(f.closed()).toHaveLength(1);
      expect(f.closed()[0]).not.toHaveProperty("answered");
      if (end === "turn close") {
        expect(JSON.parse(await f.open())).toMatchObject({ outcome: "undelivered" });
        expect(f.requested()).toHaveLength(1);
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

function mobileClarify() {
  const workspacePath = "C:/project";
  const requestId = "mobile-request";
  const events: ConversationEvent[] = [];
  const mobile = mobileQuestions({
    answerPlanQuestion(input) {
      questions.answer(input);
      return { answered: true };
    },
  });
  const questions = createPlanQuestions((event) => {
    events.push(event);
    mobile.observe({ workspacePath, requestId, event });
  });
  const tool = createDesktopToolTurn(threadId, new Set([clarifySpec.name]), (request, signal) =>
    questions.clarify(request.threadId, request.turnId, request.arguments, signal),
  );
  tool.bind(turnId);
  const controller = new AbortController();
  const result = tool.request(
    {
      threadId,
      turnId,
      callId: "mobile-clarify",
      tool: clarifySpec.name,
      arguments: {
        questions: [{ question, choices: ["Development", "Staging"], multi_select: true }],
      },
    },
    controller.signal,
  );
  return {
    result,
    controller,
    events,
    list: (version?: string) => mobile.list(workspacePath, threadId, version),
    answer: (id: string) =>
      mobile.answer(
        workspacePath,
        threadId,
        {
          id,
          answers: { q0: ["Staging", "Custom"] },
        },
        () => {},
      ),
    close: () => tool.close(),
  };
}

test("delivers and consumes one multi-select clarify reply via a current mobile client", async () => {
  const f = mobileClarify();
  try {
    await vi.waitFor(() => expect(f.list(questionAnswerVersion)).toHaveLength(1));
    const [row] = f.list(questionAnswerVersion);
    // Reading with an incompatible projection does not consume the current client's card.
    expect(f.list()).toEqual([]);
    expect(f.list("1")).toEqual([]);
    expect(f.list(questionAnswerVersion)).toEqual([row]);
    await expect(f.answer(row.id)).resolves.toEqual({ answered: true });
    const result = await f.result;
    expect(result.success).toBe(true);
    expect(JSON.parse(result.contentItems[0].text)).toMatchObject({
      outcome: "submitted",
      responses: [{ status: "answered", user_response: ["Staging", "Custom"] }],
    });
    expect(f.list(questionAnswerVersion)).toEqual([]);
    await expect(f.answer(row.id)).rejects.toThrow();
  } finally {
    f.close();
  }
});

test.each(["cancellation", "owner timeout"] as const)(
  "removes a current mobile clarify card after %s without accepting a late answer",
  async (end) => {
    const f = mobileClarify();
    try {
      await vi.waitFor(() => expect(f.list(questionAnswerVersion)).toHaveLength(1));
      const [row] = f.list(questionAnswerVersion);
      f.controller.abort(
        end === "owner timeout"
          ? new DOMException("The owner timed out", "TimeoutError")
          : undefined,
      );
      expect(await f.result).toEqual(unavailableDesktopTool);
      expect(f.list(questionAnswerVersion)).toEqual([]);
      await expect(f.answer(row.id)).rejects.toThrow();
      expect(f.events.map(({ type }) => type)).toEqual([
        "planQuestionRequested",
        "planQuestionClosed",
      ]);
      expect(f.events.at(-1)).not.toHaveProperty("answered");
    } finally {
      f.close();
    }
  },
);
