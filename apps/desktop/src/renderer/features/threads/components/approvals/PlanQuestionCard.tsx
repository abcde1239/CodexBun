import { Notification } from "@renderer/features/app/components/Notification";
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import "./plan-questions.css";
import type { QuestionAnswer, QuestionAnswers } from "@codexbun/mobile-protocol/chats";
import type { PlanQuestion, PlanQuestionEvent } from "@shared/conversation/conversation";

type AnswerDraft = {
  choice?: number | "other";
  selected?: number[];
  text?: string;
  skipped?: boolean;
};

function answerFor(question: PlanQuestion, draft?: AnswerDraft): QuestionAnswer | undefined {
  if (draft?.skipped) return null;
  if (question.multiSelect) {
    const choices = question.options.flatMap(({ label }, index) =>
      draft?.selected?.includes(index) ? [label] : [],
    );
    const custom = draft?.text?.trim();
    if (custom && !choices.includes(custom)) choices.push(custom);
    return choices.length ? choices : undefined;
  }
  const value =
    typeof draft?.choice === "number"
      ? question.options[draft.choice]?.label
      : question.allowOther && (draft?.choice === "other" || !question.options.length)
        ? draft?.text
        : undefined;
  return value?.trim() ? value : undefined;
}

export function PlanQuestionCard({
  request,
  disabled,
  onAnswer,
}: {
  request: Extract<PlanQuestionEvent, { type: "planQuestionRequested" }>;
  disabled: boolean;
  onAnswer: (answers: QuestionAnswers) => Promise<void>;
}) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const [page, setPage] = useState(0);
  const [drafts, setDrafts] = useState(() => new Map<string, AnswerDraft>());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const { questions } = request;
  const q = questions[page];
  const draft = q && drafts.get(q.id);
  const blocked = disabled || sending;
  const hasNext = page < questions.length - 1;
  const answered = q && answerFor(q, draft) !== undefined;
  const canAdvance = hasNext && answered;
  const canSubmit = hasNext
    ? canAdvance
    : questions.every((question) => answerFor(question, drafts.get(question.id)) !== undefined);
  const showText = q?.allowOther;
  const isClarify = q?.allowSkip === true;

  useLayoutEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    title.current?.focus();
  }, [page]);

  if (!q) return null;

  function moveTo(index: number) {
    moveFocus.current = true;
    setError("");
    setPage(index);
  }

  function update(patch: AnswerDraft) {
    setDrafts((previous) =>
      new Map(previous).set(q.id, { ...previous.get(q.id), skipped: false, ...patch }),
    );
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked || !canSubmit) return;
    if (canAdvance) {
      moveTo(page + 1);
      return;
    }
    const answers: QuestionAnswers = Object.create(null);
    for (const question of questions) {
      const answer = answerFor(question, drafts.get(question.id));
      if (answer === undefined) return;
      answers[question.id] = answer;
    }
    setSending(true);
    setError("");
    try {
      await onAnswer(answers);
    } catch {
      setError("未能提交答案。请确认问题仍在等待回答。");
      setSending(false);
    }
  }

  return (
    <form
      className={isClarify ? "plan-questions plan-questions--clarify" : "plan-questions"}
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => void submit(event)}
    >
      {!isClarify && (
        <div className="plan-questions-kicker">
          {request.mode === "plan" && (
            <span>
              计划<span aria-hidden="true"> · </span>
            </span>
          )}
          <bdi>{q.header}</bdi>
        </div>
      )}
      <h3
        id={`${id}-title`}
        ref={title}
        tabIndex={-1}
        className="plan-questions-title"
        aria-label={
          questions.length > 1
            ? `第 ${page + 1} 题，共 ${questions.length} 题。${q.question}`
            : undefined
        }
        dir="auto"
      >
        {q.question}
      </h3>
      <fieldset
        key={q.id}
        className="plan-questions-fields"
        aria-labelledby={`${id}-title`}
        disabled={blocked || draft?.skipped}
      >
        {q.options.map(({ label, description }, index) => {
          const textId = `${id}-option-${index}`;
          const noteId = `${textId}-description`;
          const selected = q.multiSelect
            ? draft?.selected?.includes(index)
            : draft?.choice === index;
          return (
            <label key={index} className="plan-questions-option">
              <input
                type={q.multiSelect ? "checkbox" : "radio"}
                name={`${id}-choice`}
                value={index}
                checked={selected ?? false}
                aria-labelledby={textId}
                aria-describedby={description ? noteId : undefined}
                onChange={(event) => {
                  if (!q.multiSelect) return update({ choice: index });
                  const choices = draft?.selected ?? [];
                  update({
                    selected: event.target.checked
                      ? [...choices, index]
                      : choices.filter((value) => value !== index),
                  });
                }}
              />
              {!isClarify && (
                <span className="plan-questions-number" aria-hidden="true">
                  {index + 1}.
                </span>
              )}
              <span className="plan-questions-option-text">
                <bdi id={textId}>{label}</bdi>
                {description && (
                  <small id={noteId} dir="auto" hidden={isClarify}>
                    {description}
                  </small>
                )}
              </span>
              {(selected || q.multiSelect) && (
                <svg
                  className="plan-questions-check"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  {q.multiSelect && (
                    <rect x="1" y="1" width="14" height="14" rx="3" stroke="currentColor" />
                  )}
                  {selected && (
                    <path
                      d={q.multiSelect ? "m4 8 2.5 2.5L12 5" : "m3.5 8 3 3 6-6"}
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                </svg>
              )}
            </label>
          );
        })}
        {showText && (
          <div className="plan-questions-custom">
            {!isClarify && q.options.length > 0 && <label htmlFor={`${id}-custom`}>其他</label>}
            <textarea
              id={`${id}-custom`}
              aria-label="自定义回答"
              placeholder={q.placeholder ?? (q.multiSelect ? "添加自定义选项" : "输入你的回答")}
              autoComplete="off"
              dir="auto"
              rows={2}
              maxLength={4096}
              required={!q.options.length && !draft?.skipped}
              value={draft?.text ?? ""}
              onChange={(event) => update({ choice: "other", text: event.currentTarget.value })}
              onKeyDown={(event) => {
                if (
                  event.key !== "Enter" ||
                  event.shiftKey ||
                  event.ctrlKey ||
                  event.altKey ||
                  event.metaKey ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229
                )
                  return;
                event.preventDefault();
                if (!event.repeat && !blocked && canSubmit)
                  event.currentTarget.form?.requestSubmit();
              }}
            />
          </div>
        )}
      </fieldset>
      {error && <Notification type="error">{error}</Notification>}
      <div className="plan-questions-actions">
        {questions.length > 1 && (
          <div className="plan-questions-pagination" role="group" aria-label="问题分页">
            <button
              type="button"
              aria-label="上一题"
              disabled={blocked || page === 0}
              onClick={() => moveTo(page - 1)}
            >
              <Chevron direction="back" />
            </button>
            <button
              type="button"
              aria-label="转到下一题"
              disabled={blocked || !canAdvance}
              onClick={() => moveTo(page + 1)}
            >
              <Chevron direction="forward" />
            </button>
          </div>
        )}
        {q.allowSkip && (
          <>
            {draft?.skipped && (
              <span role="status" className="plan-questions-skip-status">
                已跳过
              </span>
            )}
            <button
              type="button"
              className="plan-questions-skip"
              disabled={blocked}
              onClick={() => {
                update({ skipped: !draft?.skipped });
                if (!draft?.skipped && hasNext) moveTo(page + 1);
              }}
            >
              {draft?.skipped ? "取消跳过" : "跳过此题"}
            </button>
          </>
        )}
        <button type="submit" className="plan-questions-submit" disabled={blocked || !canSubmit}>
          {sending ? "正在提交…" : hasNext ? "下一题" : "提交"}
        </button>
      </div>
    </form>
  );
}

function Chevron({ direction }: { direction: "back" | "forward" }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d={direction === "back" ? "m10 4-4 4 4 4" : "m6 4 4 4-4 4"}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
