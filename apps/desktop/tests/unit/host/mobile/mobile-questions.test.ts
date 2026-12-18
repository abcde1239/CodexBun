import { isProgress, type MobileQuestion, type Progress } from "@codexbun/mobile-protocol/chats";
import type {
  AnswerPlanQuestion,
  DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { chatBridge } from "../../../../src/host/app/mobile/chatBridge.ts";
import { recentText, timelinePage } from "../../../../src/host/app/mobile/historyTimeline.ts";
import { listenChatBridge } from "../../../../src/host/app/mobile/listenChatBridge.ts";

const path = "/private/project";
const otherPath = "/private/other-project";
const source = { workspacePath: path, requestId: "private-request" };
const threadId = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
const otherThread = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const ref = {
  threadId,
  turnId: "private-turn",
  itemId: "private-item",
  questionKey: "private-key",
};
const prompt = {
  id: "color",
  header: "Color",
  question: "Pick a color",
  options: [{ label: "Blue", description: "Cool" }],
  allowOther: false,
};
const answers = { color: "Blue" };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0)) close();
  vi.unstubAllGlobals();
});

async function fixture() {
  const answerPlanQuestion = vi.fn((_input: AnswerPlanQuestion) => ({ answered: true }) as const);
  const threads = [threadId, otherThread].map((id) => ({ id, title: id }));
  let saved = [path, otherPath];
  const bridge = chatBridge(
    { getProjectThreads: async () => ({ threads }), submitMessage: vi.fn(), answerPlanQuestion },
    { savedPaths: () => saved, projectThreads: () => ({ activeThreadId: threadId, threads }) },
    vi.fn(),
  );
  const close = () => bridge.close();
  cleanups.push(close);
  const [project, otherProject] = (await bridge.dispatch({ action: "projects" })) as {
    id: string;
  }[];
  const [main, other] = (await bridge.dispatch({ action: "threads", route: project.id })) as {
    id: string;
  }[];
  const [sameThreadOtherProject] = (await bridge.dispatch({
    action: "threads",
    route: otherProject.id,
  })) as { id: string }[];
  const list = (route = main.id) =>
    bridge.dispatch({ action: "questions", route }) as Promise<MobileQuestion[]>;
  const answer = (
    id: string,
    commit?: () => Promise<void>,
    route = main.id,
    text: unknown = answers,
  ) => bridge.dispatch({ action: "answerQuestion", route, op: id, text }, commit);
  const requested = (extra: Partial<DesktopConversationEvent> = {}, eventRef = ref) => {
    const question = {
      ...prompt,
      internalDefault: "private-default",
      ...(extra.event?.type === "planQuestionRequested" ? extra.event.questions[0] : {}),
      options: [{ ...prompt.options[0], internalValue: "private-option" }],
    };
    bridge.observe({
      ...source,
      ...extra,
      event: { ...eventRef, type: "planQuestionRequested", mode: "default", questions: [question] },
    });
  };
  const closed = (extra: Partial<DesktopConversationEvent> = {}, eventRef = ref) => {
    bridge.observe({ ...source, ...extra, event: { ...eventRef, type: "planQuestionClosed" } });
  };
  return {
    bridge,
    main: main.id,
    other: other.id,
    otherProject: sameThreadOtherProject.id,
    list,
    answer,
    requested,
    closed,
    answerPlanQuestion,
    removeProject: () => {
      saved = [otherPath];
    },
    close: () => {
      cleanups.splice(cleanups.indexOf(close), 1);
      close();
    },
  };
}

it("projects only public fields, keeps handles across re-queries, and binds the answer to its exact route", async () => {
  const h = await fixture();
  h.requested();
  h.requested();
  h.requested({ sideChat: true }, { ...ref, questionKey: "side-key" });
  const [row] = await h.list();
  expect(row.id).toMatch(/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/);
  expect(await h.list()).toEqual([
    { id: row.id, mode: "default", questions: [prompt], permissionMode: "read-only" },
  ]);
  await expect(h.list(h.other)).resolves.toEqual([]);
  await expect(h.list(h.otherProject)).resolves.toEqual([]);
  const commit = vi.fn(async () => {});
  await expect(h.answer(row.id, commit, h.other)).rejects.toThrow();
  await expect(h.answer(row.id, commit, h.otherProject)).rejects.toThrow();
  await expect(h.answer(ref.questionKey, commit)).rejects.toThrow();
  await expect(h.answer(row.id, commit, h.main, { color: ["Blue"] })).rejects.toThrow();
  expect(commit).not.toHaveBeenCalled();
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  await expect(h.answer(row.id, commit)).resolves.toEqual({ answered: true });
  expect(commit).toHaveBeenCalledOnce();
  expect(h.answerPlanQuestion).toHaveBeenCalledExactlyOnceWith({ ...source, ...ref, answers });
  await expect(h.list()).resolves.toEqual([]);
  await expect(h.answer(row.id, commit)).rejects.toThrow();
  expect(commit).toHaveBeenCalledOnce();
});

it("preserves the same question handle for older phones and phones opting into hints", async () => {
  const h = await fixture();
  h.requested({
    event: {
      ...ref,
      type: "planQuestionRequested",
      mode: "default",
      questions: [{ ...prompt, allowOther: true, placeholder: "例如：深蓝色" }],
    },
  });
  const [old] = await h.list();
  const [current] = (await h.bridge.dispatch({
    action: "questions",
    route: h.main,
    text: "1",
  })) as MobileQuestion[];
  expect(old?.questions[0]).not.toHaveProperty("placeholder");
  expect(current?.id).toBe(old?.id);
  expect(current?.questions[0]?.placeholder).toBe("例如：深蓝色");
  await expect(h.answer(old!.id, undefined, h.main, { color: "深蓝色" })).resolves.toEqual({
    answered: true,
  });
});

it("never reuses a question handle after its permission mode changes", async () => {
  const h = await fixture();
  h.requested({ questionPermissionMode: "full-access" });
  const [full] = await h.list();
  expect(full.permissionMode).toBe("full-access");
  h.requested({ questionPermissionMode: "full-access" });
  expect(await h.list()).toEqual([full]);
  const commit = vi.fn(async () => h.requested());
  await expect(h.answer(full.id, commit)).rejects.toThrow();
  expect(commit).toHaveBeenCalledOnce();
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  const [readOnly] = await h.list();
  expect(readOnly.permissionMode).toBe("read-only");
  expect(readOnly.id).not.toBe(full.id);
  await expect(h.answer(full.id)).rejects.toThrow();
  await expect(h.answer(readOnly.id)).resolves.toEqual({ answered: true });
});

it("keeps approval-only side routes out of question reads and answers", async () => {
  const h = await fixture();
  const approve = vi.fn();
  // Use a separate bridge with approval support and omit the side thread from the normal catalog.
  const threads = [{ id: threadId, title: "Main" }];
  const bridge = chatBridge(
    {
      getProjectThreads: async () => ({ threads }),
      submitMessage: vi.fn(),
      decideCommandApproval: approve,
      answerPlanQuestion: h.answerPlanQuestion,
    },
    { savedPaths: () => [path], projectThreads: () => ({ activeThreadId: threadId, threads }) },
    vi.fn(),
  );
  cleanups.push(() => bridge.close());
  const side = { ...source, sideChat: true } as const;
  const target = { ...ref, threadId: otherThread };
  bridge.observe({
    ...side,
    event: { ...target, type: "planQuestionRequested", questions: [prompt] },
  });
  const [project] = (await bridge.dispatch({ action: "projects" })) as { id: string }[];
  const routes = async () =>
    (await bridge.dispatch({ action: "threads", route: project.id })) as { id: string }[];
  expect(await routes()).toHaveLength(1);
  bridge.observe({
    ...side,
    event: {
      ...target,
      type: "commandApprovalRequested",
      approvalKey: "approval",
      command: "git status",
      cwd: path,
      reason: null,
      hasRuleSuggestion: false,
    },
  });
  const [, route] = await routes();
  await expect(bridge.dispatch({ action: "questions", route: route.id })).rejects.toThrow();
  await expect(
    bridge.dispatch({ action: "answerQuestion", route: route.id, op: threadId, text: answers }),
  ).rejects.toThrow();
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
});

it("scopes close and terminal events, and returns only currently pending questions on reconnect", async () => {
  const h = await fixture();
  h.requested();
  const second = { ...ref, itemId: "second-item", questionKey: "second-key" };
  h.bridge.observe({
    ...source,
    event: { ...second, type: "planQuestionRequested", questions: [prompt] },
  });
  const rows = await h.list();
  expect(rows.map(({ mode }) => mode)).toEqual(["default", "plan"]);
  h.closed({ workspacePath: otherPath });
  h.closed({ requestId: "other-request" });
  h.closed({ sideChat: true });
  h.closed({}, { ...ref, threadId: otherThread });
  h.closed({}, { ...ref, turnId: "other-turn" });
  h.closed({}, { ...ref, itemId: "other-item" });
  h.bridge.observe({ ...source, event: { ...ref, type: "completed", turnId: "other-turn" } });
  h.bridge.observe({
    ...source,
    event: { type: "error", submissionRejected: true, message: "duplicate" },
  });
  expect(await h.list()).toEqual(rows);
  h.closed();
  expect(await h.list()).toEqual([rows[1]]);
  h.bridge.observe({ ...source, event: { ...ref, type: "interrupted" } });
  expect(await h.list()).toEqual([]);
  h.requested({}, { ...ref, questionKey: "new-key", turnId: "new-turn" });
  expect(await h.list()).toHaveLength(1);
  h.bridge.observe({ ...source, event: { type: "error", message: "Engine disconnected" } });
  expect(await h.list()).toEqual([]);
});

it.each(["desktop answer", "project removed", "host shutdown"])(
  "rejects a phone answer when awaiting commit and racing with %s",
  async (race) => {
    const h = await fixture();
    h.requested();
    const [row] = await h.list();
    const commit = vi.fn(async () => {
      if (race === "desktop answer") h.closed();
      else if (race === "project removed") h.removeProject();
      else h.close();
    });
    await expect(h.answer(row.id, commit)).rejects.toThrow();
    expect(commit).toHaveBeenCalledOnce();
    expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  },
);

it("lets only one phone win and leaves the question pending if commit or validation fails", async () => {
  const h = await fixture();
  h.requested();
  const [row] = await h.list();
  await expect(
    h.answer(row.id, async () => {
      throw Error("revoked");
    }),
  ).rejects.toThrow();
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  await expect(h.answer(row.id, undefined, h.main, { color: "Red" })).rejects.toThrow();
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  h.answerPlanQuestion.mockImplementationOnce(() => {
    throw Error("invalid answer");
  });
  await expect(h.answer(row.id)).rejects.toThrow();
  expect(await h.list()).toEqual([row]);
  h.answerPlanQuestion.mockClear();
  const commit = async () => {};
  const result = await Promise.allSettled([h.answer(row.id, commit), h.answer(row.id, commit)]);
  expect(result.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
  expect(h.answerPlanQuestion).toHaveBeenCalledOnce();
  expect(await h.list()).toEqual([]);
});

it("requires a commit ticket for writes but not reads at the authenticated listener", async () => {
  const h = await fixture();
  h.requested();
  const key = "a".repeat(64);
  const ticket = "cccccccc-cccc-4ccc-accc-cccccccccccc";
  let fetchChat!: (request: Request) => Response | Promise<Response>;
  vi.stubGlobal("Bun", {
    serve(options: { fetch: typeof fetchChat }) {
      fetchChat = options.fetch;
    },
  });
  const commit = vi.fn(async () => {});
  listenChatBridge(key, h.bridge, undefined, commit);
  const post = (body: object) =>
    fetchChat(
      new Request("http://127.0.0.1/chat", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      }),
    );
  const list = await post({ action: "questions", route: h.main });
  expect(list.status).toBe(200);
  expect(list.headers.get("cache-control")).toBe("no-store");
  const [{ id }] = (await list.json()) as MobileQuestion[];
  const write = { action: "answerQuestion", route: h.main, op: id, text: answers };
  expect((await post(write)).status).toBe(409);
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  expect(commit).not.toHaveBeenCalled();
  expect(await (await post({ ...write, ticket })).json()).toEqual({ answered: true });
  expect(commit).toHaveBeenCalledExactlyOnceWith(ticket);
  expect(h.answerPlanQuestion).toHaveBeenCalledOnce();
});

it("streams a bounded pending question count only for the owning mobile turn", async () => {
  const h = await fixture();
  const op = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const submit = { action: "send", route: h.main, op, text: "Question test" };
  const progress = () => h.bridge.dispatch({ action: "progress", route: h.main, op });
  await h.bridge.dispatch(submit);
  const mobileSource = { requestId: op, workspacePath: path };
  const reader = h.bridge.stream(h.main, op, new AbortController().signal).body!.getReader();
  const read = async () => {
    const { value } = await reader.read();
    const frame: unknown = JSON.parse(new TextDecoder().decode(value));
    if (!isProgress(frame)) throw Error("Invalid progress frame");
    return frame;
  };
  const zero = { status: "pending", pendingQuestions: 0 };
  expect(await read()).not.toHaveProperty("pendingQuestions");
  h.bridge.observe({ ...mobileSource, event: { ...ref, type: "turn" } });
  expect(await read()).toMatchObject({ status: "pending", turnAccepted: true });

  h.requested();
  h.requested({ ...mobileSource, workspacePath: otherPath });
  h.requested({ ...mobileSource, sideChat: true });
  h.requested(mobileSource, { ...ref, threadId: otherThread });
  h.requested(mobileSource, { ...ref, turnId: "different-turn" });
  expect(await progress()).not.toHaveProperty("pendingQuestions");

  h.requested(mobileSource);
  h.requested(mobileSource);
  expect(await progress()).toMatchObject({ pendingQuestions: 1 });
  expect(await read()).toMatchObject({ status: "pending", pendingQuestions: 1 });

  const batchRefs = Array.from({ length: 4 }, (_, i) => ({
    ...ref,
    itemId: `item-${i}`,
    questionKey: `question-${i}`,
  }));
  for (const batchRef of batchRefs) h.requested(mobileSource, batchRef);
  expect(await progress()).toMatchObject({ pendingQuestions: 4 });
  expect(await read()).toMatchObject({ status: "pending", pendingQuestions: 4 });

  h.closed(mobileSource, { ...ref, turnId: "different-turn" });
  for (const batchRef of [...batchRefs, ref]) h.closed(mobileSource, batchRef);
  expect(await progress()).toMatchObject(zero);
  expect(await read()).toMatchObject(zero);

  h.requested(mobileSource, { ...ref, questionKey: "last-question" });
  expect(await read()).toMatchObject({ status: "pending", pendingQuestions: 1 });
  h.bridge.observe({ ...mobileSource, event: { ...ref, type: "completed" } });
  const terminal = await read();
  expect(terminal).toMatchObject({ status: "completed" });
  expect(terminal).not.toHaveProperty("pendingQuestions");
  expect(await progress()).not.toHaveProperty("pendingQuestions");
  expect(await reader.read()).toMatchObject({ done: true });
});

it("projects confirmed answers on their original live turn and restores the same bounded activity", async () => {
  const h = await fixture();
  const op = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const mobileSource = { requestId: op, workspacePath: path };
  const progress = (route = h.main) => h.bridge.dispatch({ action: "progress", route, op });
  const answered = {
    itemId: ref.itemId,
    questions: [{ question: prompt.question, answer: "Blue\nGreen" }],
  };
  const closed = { ...ref, type: "planQuestionClosed" as const, answered };
  await h.bridge.dispatch({ action: "send", route: h.main, op, text: "Question test" });
  h.bridge.observe({ ...mobileSource, event: { ...ref, type: "turn" } });
  h.requested(mobileSource);
  h.closed(mobileSource);
  expect(await progress()).not.toHaveProperty("timeline");
  h.bridge.observe({ ...mobileSource, workspacePath: otherPath, event: closed });
  h.bridge.observe({ ...mobileSource, sideChat: true, event: closed });
  h.bridge.observe({ ...mobileSource, event: { ...closed, threadId: otherThread } });
  h.bridge.observe({ ...mobileSource, event: { ...closed, turnId: "wrong-turn" } });
  expect(await progress()).not.toHaveProperty("timeline");

  h.requested(mobileSource);
  h.bridge.observe({ ...mobileSource, event: closed });
  h.bridge.observe({ ...mobileSource, event: closed });
  const live = await progress();
  expect(isProgress(live)).toBe(true);
  expect(live).toMatchObject({ status: "pending", pendingQuestions: 0, reply: "" });
  if (!isProgress(live)) throw Error("Invalid progress");
  expect(live.timeline).toEqual([
    {
      id: expect.stringMatching(/^[a-f0-9]{24}$/),
      role: "activity",
      kind: "tool",
      status: "completed",
      text: "已回答问题",
      answeredQuestion: answered.questions,
    },
  ]);
  expect(JSON.stringify(live)).not.toMatch(/private-(item|turn|key)/);
  await expect(progress(h.other)).rejects.toThrow();
  expect(h.answerPlanQuestion).not.toHaveBeenCalled();
  const reply = { ...ref, itemId: "reply", type: "message" as const, text: "Continued" };
  h.bridge.observe({ ...mobileSource, event: reply });
  const restored = timelinePage([
    {
      threadId,
      turnId: ref.turnId,
      prompt: "Question test",
      status: "completed",
      events: [reply],
      answeredQuestions: [answered, answered],
    },
  ]);
  expect(restored.lines.slice(1)).toEqual(((await progress()) as Progress).timeline);
  expect(
    recentText([
      {
        threadId,
        turnId: ref.turnId,
        prompt: "Question test",
        status: "completed",
        events: [reply],
        answeredQuestions: [answered],
      },
    ]).map(({ text }) => text),
  ).toEqual(["Question test", "Continued"]);
});

it("bounds the displayed answer payload and rejects unbounded progress input", () => {
  const { lines } = timelinePage([
    {
      threadId,
      turnId: ref.turnId,
      prompt: "",
      status: "completed",
      events: [],
      answeredQuestions: [
        {
          itemId: ref.itemId,
          questions: Array.from({ length: 12 }, () => ({
            question: "Q".repeat(4096),
            answer: "🙂".repeat(2048),
          })),
        },
      ],
    },
  ]);
  expect(lines).toHaveLength(1);
  expect(isProgress({ status: "completed", reply: "", timeline: lines })).toBe(true);
  const row = lines[0];
  expect(row).toMatchObject({ answeredQuestion: expect.any(Array) });
  expect(JSON.stringify(row).length).toBeLessThan(1700);
  const malformed = (answeredQuestion: unknown) =>
    isProgress({ status: "pending", reply: "", timeline: [{ ...row, answeredQuestion }] });
  expect(malformed([{ question: "Q", answer: "A".repeat(2000) }])).toBe(false);
  expect(malformed([{ question: "Q", answer: "A", questionKey: "private" }])).toBe(false);
  expect(malformed(Array.from({ length: 13 }, () => ({ question: "Q", answer: "A" })))).toBe(false);
  expect(isProgress({ status: "pending", reply: "", timeline: [{ ...row, id: ref.itemId }] })).toBe(
    false,
  );
});
