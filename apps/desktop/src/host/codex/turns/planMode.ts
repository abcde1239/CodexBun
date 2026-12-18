import type {
  AnsweredQuestion,
  AnswerPlanQuestion,
  ConversationEvent,
  PlanQuestion,
} from "@shared/conversation/conversation.ts";
import { matchesQuestionAnswers } from "@codexbun/mobile-protocol/chats";
import { randomUUID } from "node:crypto";
import { openAppServer, type Packet, type UserInputReply } from "../client/appServer.ts";
import { clarifyResponse, parseClarifyArguments, type ClarifyOutcome } from "./clarify.ts";

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
}

const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
export function planEffort(value: unknown): string | null {
  return typeof value === "string" && efforts.includes(value) ? value : null;
}

export function codexModel(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
}

export function modelDisplay(name: unknown, reasoning: unknown) {
  const model = codexModel(name);
  if (!model || model.length > 200 || /[\r\n\t]/u.test(model)) return;
  const effort = planEffort(reasoning);
  return { model, ...(effort ? { effort } : {}) };
}

export function readPlanModes(data: unknown) {
  if (!Array.isArray(data)) return;
  const modes = data.map(asRecord);
  const plans = modes.filter((mode) => mode?.mode === "plan");
  if (plans.length !== 1 || modes.filter((mode) => mode?.mode === "default").length !== 1) return;
  return { effort: planEffort(plans[0]?.reasoning_effort) };
}

export async function discoverPlanMode(workspace: string, binary?: string, owner?: AbortSignal) {
  const timeout = AbortSignal.timeout(10_000);
  const signal = owner ? AbortSignal.any([owner, timeout]) : timeout;
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    purpose: "plan-discovery",
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return Boolean(readPlanModes((await server.request("collaborationMode/list", {}))?.data));
  } finally {
    await server.close();
  }
}

const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && Boolean(value.trim());

export function readPlanQuestion(
  packet: Packet,
  reply: UserInputReply,
  threadId: string,
  mode: "plan" | "default",
) {
  const { id, params } = packet;
  if (
    id === undefined ||
    params?.threadId !== threadId ||
    !text(params.turnId, 256) ||
    !text(params.itemId, 256) ||
    (params.isBlocking !== undefined && typeof params.isBlocking !== "boolean") ||
    (mode === "plan" && params.isBlocking === false) ||
    !Array.isArray(params.questions) ||
    params.questions.length < 1 ||
    params.questions.length > 12
  )
    return;
  const questions: PlanQuestion[] = [];
  const ids = new Set<string>();
  for (const value of params.questions) {
    const q = asRecord(value);
    // No secret fields, including mixed batches. Do not forward prompt/options or default answers.
    if (
      !q ||
      q.isSecret !== false ||
      typeof q.isOther !== "boolean" ||
      !text(q.id, 128) ||
      ids.has(q.id) ||
      !text(q.header, 256) ||
      !text(q.question, 4096) ||
      (q.options != null && (!Array.isArray(q.options) || q.options.length > 12))
    )
      return;
    const options: PlanQuestion["options"] = [];
    for (const value of q.options ?? []) {
      const option = asRecord(value);
      if (
        !option ||
        !text(option.label, 256) ||
        typeof option.description !== "string" ||
        option.description.length > 4096 ||
        options.some(({ label }) => label === option.label)
      )
        return;
      options.push({ label: option.label, description: option.description });
    }
    if (mode === "plan" && !options.length && !q.isOther) return;
    ids.add(q.id);
    questions.push({
      id: q.id,
      header: q.header,
      question: q.question,
      options,
      allowOther: q.isOther || options.length === 0,
    });
  }
  return {
    id,
    reply,
    event: {
      type: "planQuestionRequested",
      mode,
      threadId,
      turnId: params.turnId,
      itemId: params.itemId,
      questionKey: randomUUID(),
      questions,
    } as const,
  };
}

type Request = NonNullable<ReturnType<typeof readPlanQuestion>>;
export function createPlanQuestions(onEvent: (event: ConversationEvent) => void) {
  const pending = new Map<Request["id"], Request>();
  let closed = false;
  function enqueue(request: Request, turnId: string) {
    if (closed || request.event.turnId !== turnId || pending.size >= 4) return false;
    pending.set(request.id, request);
    onEvent(request.event);
    return true;
  }
  function close(request: Request, questions?: AnsweredQuestion["questions"]) {
    if (pending.get(request.id) !== request) return;
    pending.delete(request.id);
    const { threadId, turnId, itemId, questionKey } = request.event;
    onEvent({
      type: "planQuestionClosed",
      threadId,
      turnId,
      itemId,
      questionKey,
      ...(questions && { answered: { itemId, questions } }),
    });
  }
  return {
    async clarify(threadId: string, turnId: string, args: unknown, signal: AbortSignal) {
      const questions = parseClarifyArguments(args);
      const abortOutcome = () =>
        signal.reason?.name === "TimeoutError" ? "timed_out" : "cancelled";
      if (signal.aborted) return clarifyResponse(questions, abortOutcome());
      const id = randomUUID();
      const answer = Promise.withResolvers<string>();
      let settled = false;
      function finish(outcome: ClarifyOutcome, answers?: Parameters<UserInputReply>[0]) {
        if (settled) return false;
        settled = true;
        answer.resolve(clarifyResponse(questions, outcome, answers));
        return outcome === "submitted";
      }
      const request: Request = {
        id,
        reply: (answers) =>
          finish(signal.aborted ? abortOutcome() : answers ? "submitted" : "cancelled", answers),
        event: {
          type: "planQuestionRequested",
          mode: "default",
          threadId,
          turnId,
          itemId: id,
          questionKey: randomUUID(),
          questions: questions.map(({ id, question, choices, placeholder, multiSelect }) => ({
            id,
            header: "确认问题",
            question,
            options: choices.map((label, index) => ({
              label,
              description: !multiSelect && choices.length > 1 && index === 0 ? "推荐" : "",
            })),
            allowOther: true,
            allowSkip: true,
            ...(multiSelect && { multiSelect }),
            ...(placeholder !== undefined && { placeholder }),
          })),
        },
      };
      const abort = () => {
        finish(abortOutcome());
        close(request);
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        if (!enqueue(request, turnId)) finish("undelivered");
        return await answer.promise;
      } finally {
        signal.removeEventListener("abort", abort);
        close(request);
      }
    },
    request(request: Request, turnId: string) {
      if (!enqueue(request, turnId)) return request.reply();
    },
    resolved(id: Request["id"]) {
      const request = pending.get(id);
      if (request) close(request);
    },
    clear() {
      closed = true;
      for (const request of pending.values()) {
        request.reply();
        close(request);
      }
    },
    answer(input: AnswerPlanQuestion) {
      const request = [...pending.values()].find(
        ({ event }) =>
          event.questionKey === input.questionKey &&
          event.threadId === input.threadId &&
          event.turnId === input.turnId &&
          event.itemId === input.itemId,
      );
      if (!request) throw new Error("问题已失效。");
      const values = asRecord(input.answers);
      const { questions } = request.event;
      if (!values || Object.keys(values).length !== questions.length)
        throw new Error("请回答所有问题。");
      if (!matchesQuestionAnswers(questions, values)) throw new Error("问题的答案无效。");
      const answers: Record<string, { answers: string[] }> = Object.create(null);
      const summary: AnsweredQuestion["questions"] = [];
      for (const q of questions) {
        const value = values[q.id];
        const answer = Array.isArray(value) ? [...value] : value;
        answers[q.id] = {
          answers: answer === null ? [] : Array.isArray(answer) ? answer : [answer],
        };
        summary.push({ question: q.question, answer });
      }
      let sent = false;
      try {
        sent = request.reply(answers);
      } finally {
        close(request, sent ? summary : undefined);
      }
      if (!sent) throw new Error("问题已失效。");
    },
  };
}
