import { createHash } from "node:crypto";
import {
  isMobileAnsweredQuestionLine,
  isQuestionAnswer,
  mobileAnsweredQuestionLabel,
  mobileAnsweredQuestionMaxItems,
  mobileAnsweredQuestionMaxText,
} from "@codexbun/mobile-protocol/chats";
import type { AnsweredQuestion } from "@shared/conversation/conversation.ts";

function fit(text: string, limit: number) {
  if (text.length <= limit) return text;
  let end = limit - 1;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(0, end).trimEnd() + "…";
}

export function mobileAnsweredQuestion(thread: string, turn: string, answer: AnsweredQuestion) {
  if (
    typeof answer?.itemId !== "string" ||
    !answer.itemId ||
    answer.itemId.length > 256 ||
    !Array.isArray(answer.questions) ||
    answer.questions.length === 0 ||
    answer.questions.length > mobileAnsweredQuestionMaxItems
  )
    return;
  let remaining = mobileAnsweredQuestionMaxText;
  const questions = [];
  for (const [index, entry] of answer.questions.entries()) {
    if (typeof entry?.question !== "string" || !isQuestionAnswer(entry.answer)) return;
    const available = Math.floor(remaining / (answer.questions.length - index));
    // Give a short question's unused space to its answer, and short pairs to later pairs.
    const question = fit(entry.question.trim(), Math.floor(available * 0.4));
    const display = Array.isArray(entry.answer)
      ? entry.answer.join("\n")
      : (entry.answer ?? "已跳过");
    const text = fit(display.trim(), available - question.length);
    remaining -= question.length + text.length;
    questions.push({ question, answer: text });
  }
  const row = {
    role: "activity",
    kind: "tool",
    status: "completed",
    id: createHash("sha256")
      .update(JSON.stringify([thread, turn, "answered-question", answer.itemId]))
      .digest("hex")
      .slice(0, 24),
    text: mobileAnsweredQuestionLabel,
    answeredQuestion: questions,
  };
  return isMobileAnsweredQuestionLine(row) ? row : undefined;
}
