import { randomUUID } from "node:crypto";
import {
  isMobileQuestion,
  isMobileQuestionAnswer,
  isPermissionMode,
  matchesQuestionAnswers,
  projectMobileQuestion,
  type MobileQuestion,
} from "@codexbun/mobile-protocol/chats";
import type {
  AnswerPlanQuestion,
  DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";

export type QuestionHost = {
  answerPlanQuestion?(this: void, answer: AnswerPlanQuestion): { answered: true };
};

type PendingQuestion = {
  target: Omit<AnswerPlanQuestion, "answers">;
  row: MobileQuestion;
};

export function mobileQuestions(host: QuestionHost) {
  const pending = new Map<string, PendingQuestion>();

  function countForTurn({ workspacePath, requestId, threadId, turnId }: PendingQuestion["target"]) {
    let count = 0;
    for (const { target } of pending.values()) {
      if (
        target.workspacePath === workspacePath &&
        target.requestId === requestId &&
        target.threadId === threadId &&
        target.turnId === turnId &&
        ++count === 4
      )
        break;
    }
    return count;
  }

  function observe(message: DesktopConversationEvent) {
    const { event, workspacePath, requestId } = message;
    if (message.sideChat) return;
    if (event.type === "planQuestionRequested" || event.type === "planQuestionClosed") {
      const { threadId, turnId, itemId, questionKey } = event;
      const existing = [...pending.values()].find(
        ({ target }) =>
          target.workspacePath === workspacePath &&
          target.requestId === requestId &&
          target.threadId === threadId &&
          target.turnId === turnId &&
          target.itemId === itemId &&
          target.questionKey === questionKey,
      );
      if (event.type === "planQuestionClosed") {
        if (!existing) return;
        pending.delete(existing.row.id);
        return countForTurn(existing.target);
      }
      if (!host.answerPlanQuestion) return;
      const mode = event.mode ?? "plan";
      const permissionMode = isPermissionMode(message.questionPermissionMode)
        ? message.questionPermissionMode
        : "read-only";
      // A relay grant checked against the old mode must not authorize a replacement row.
      if (existing) {
        if (existing.row.mode === mode && existing.row.permissionMode === permissionMode) return;
        pending.delete(existing.row.id);
      } else if (pending.size >= 128) return;

      const row = {
        id: randomUUID(),
        mode,
        permissionMode,
        questions: event.questions.map(
          ({ id, header, question, options, allowOther, placeholder, multiSelect, allowSkip }) => ({
            id,
            header,
            question,
            options: options.map(({ label, description }) => ({ label, description })),
            allowOther,
            ...(placeholder !== undefined && { placeholder }),
            ...(multiSelect && { multiSelect }),
            ...(allowSkip && { allowSkip }),
          }),
        ),
      };
      const target = { workspacePath, requestId, threadId, turnId, itemId, questionKey };
      if (!isMobileQuestion(row)) return existing ? countForTurn(target) : undefined;
      pending.set(row.id, { row, target });
      return countForTurn(target);
    }
    if (
      event.type !== "completed" &&
      event.type !== "interrupted" &&
      (event.type !== "error" || event.submissionRejected)
    )
      return;
    // Workspace errors carry the request envelope, while terminal turn events also carry engine IDs.
    for (const [id, { target }] of pending)
      if (
        target.workspacePath === workspacePath &&
        target.requestId === requestId &&
        (event.type === "error" ||
          (event.threadId === target.threadId && event.turnId === target.turnId))
      )
        pending.delete(id);
  }

  return {
    observe,
    clear: () => pending.clear(),
    list(path: string, thread: string, version?: unknown) {
      return [...pending.values()].flatMap(({ target, row }) => {
        if (target.workspacePath !== path || target.threadId !== thread) return [];
        const projected = projectMobileQuestion(row, version);
        return projected ? [projected] : [];
      });
    },
    async answer(
      path: string,
      thread: string,
      input: unknown,
      assertAuthorized: () => void,
      commit?: () => Promise<void>,
    ) {
      const answer = host.answerPlanQuestion;
      if (!answer || !isMobileQuestionAnswer(input)) throw Error("rejected");
      const { id } = input;
      const entry = pending.get(id);
      if (!entry || entry.target.workspacePath !== path || entry.target.threadId !== thread)
        throw Error("rejected");
      if (!matchesQuestionAnswers(entry.row.questions, input.answers)) throw Error("rejected");
      const answers = Object.fromEntries(
        Object.entries(input.answers).map(([key, value]) => [
          key,
          Array.isArray(value) ? [...value] : value,
        ]),
      );
      if (commit) await commit();
      assertAuthorized();
      if (pending.get(id) !== entry) throw Error("rejected");
      // Desktop and phone enter the same synchronous owner; it validates and closes the question.
      answer({ ...entry.target, answers });
      pending.delete(id);
      return { answered: true } as const;
    },
  };
}
