import {
  isQuestionPlaceholder,
  questionPlaceholderMaxLength,
} from "@codexbun/mobile-protocol/chats";
import { DesktopToolError, type DesktopToolSpec } from "../../platform/toolContract.ts";

const maxQuestions = 5;
const maxChoices = 4;
const maxQuestionLength = 4096;
const maxChoiceLength = 256;

export const clarifySpec: DesktopToolSpec = {
  name: "clarify",
  description:
    "Ask the user for a decision or feedback when the task needs an answer that available evidence and prior instructions cannot resolve. Put independent questions in one call and ask dependent questions separately. Omit choices for an open-ended question; otherwise put the recommended choice first and the form offers a custom answer. Options go only in choices. Set multi_select to true when the user can choose more than one option. The user can skip each question; skipped or unanswered questions do not imply a choice. Results contain responses in question order and an outcome: submitted, cancelled, timed_out or undelivered. Each response is answered, skipped or unanswered. An answered response contains one string or, for multi_select, an array including any custom answer. Use submitted answers in this turn. Answers clarify intent, not current target state. Recheck affected facts. If a required answer is missing, pause actions that depend on it. Do not repeat cancelled, skipped or unanswered questions automatically. This tool does not grant permission for another action or collect secrets.",
  inputSchema: {
    type: "object",
    required: ["questions"],
    additionalProperties: false,
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: maxQuestions,
        items: {
          type: "object",
          required: ["question"],
          additionalProperties: false,
          properties: {
            question: { type: "string", minLength: 1, maxLength: maxQuestionLength },
            choices: {
              type: "array",
              maxItems: maxChoices,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: maxChoiceLength },
            },
            placeholder: {
              type: "string",
              minLength: 1,
              maxLength: questionPlaceholderMaxLength,
              description:
                "Optional prompt for the free-text answer field; do not put an answer here.",
            },
            multi_select: {
              type: "boolean",
              description:
                "Allow selecting multiple choices and one custom answer. Requires at least one choice. Defaults to false.",
            },
          },
        },
      },
    },
  },
};

type ClarifyQuestion = {
  id: string;
  question: string;
  choices: string[];
  placeholder?: string;
  multiSelect?: true;
};
export type ClarifyOutcome = "submitted" | "cancelled" | "timed_out" | "undelivered";

const invalid = () => new DesktopToolError("invalid_arguments");
function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === null || prototype === Object.prototype) return value as Record<string, unknown>;
}

const readText = (value: unknown, maxLength: number) =>
  typeof value === "string" && value.trim() && value.length <= maxLength ? value.trim() : undefined;

export function parseClarifyArguments(value: unknown): ClarifyQuestion[] {
  const input = record(value);
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, "questions") ||
    !Array.isArray(input.questions) ||
    input.questions.length < 1 ||
    input.questions.length > maxQuestions
  )
    throw invalid();
  return Array.from(input.questions, (value: unknown, index) => {
    const entry = record(value);
    if (
      !entry ||
      Object.keys(entry).some(
        (key) => !["question", "choices", "placeholder", "multi_select"].includes(key),
      ) ||
      (Object.hasOwn(entry, "multi_select") && typeof entry.multi_select !== "boolean")
    )
      throw invalid();
    const question =
      Object.hasOwn(entry, "question") && readText(entry.question, maxQuestionLength);
    if (!question) throw invalid();
    const labels = new Set<string>();
    if (Object.hasOwn(entry, "choices")) {
      if (!Array.isArray(entry.choices) || entry.choices.length > maxChoices) throw invalid();
      for (const value of entry.choices) {
        const label = readText(value, maxChoiceLength);
        if (!label || labels.has(label)) throw invalid();
        labels.add(label);
      }
    }
    if (entry.multi_select === true && !labels.size) throw invalid();
    const placeholder = entry.placeholder;
    if (Object.hasOwn(entry, "placeholder") && !isQuestionPlaceholder(placeholder)) throw invalid();
    return {
      id: `q${index}`,
      question,
      choices: [...labels],
      ...(entry.multi_select === true && { multiSelect: true }),
      ...(typeof placeholder === "string" && { placeholder }),
    };
  });
}

const notices = {
  cancelled: "The question was cancelled. No answer was submitted.",
  timed_out: "The question expired. No answer was submitted.",
  undelivered: "This turn could not display the questions. No answer was submitted.",
};

export function clarifyResponse(
  questions: ClarifyQuestion[],
  outcome: ClarifyOutcome,
  answers?: Record<string, { answers: string[] }>,
): string {
  return JSON.stringify({
    responses: questions.map(({ id, question, choices, multiSelect }) => {
      const values = outcome === "submitted" ? answers?.[id]?.answers : undefined;
      const status = values === undefined ? "unanswered" : values.length ? "answered" : "skipped";
      return {
        question,
        choices_offered: choices.length ? choices : null,
        status,
        user_response: values?.length ? (multiSelect ? values : values[0]) : null,
      };
    }),
    outcome,
    ...(outcome !== "submitted" && { notice: notices[outcome] }),
  });
}
