import { useState } from "react";
import type { AnsweredQuestion } from "@shared/conversation/conversation";
import "./answered-questions.css";

export function AnsweredQuestions({ items }: { items?: readonly AnsweredQuestion[] }) {
  const [open, setOpen] = useState(true);
  const questions = items?.flatMap((item) => item.questions) ?? [];
  const count = questions.filter(({ answer }) => answer !== null).length;
  const skipped = questions.length - count;
  if (!items || questions.length === 0) return null;
  return (
    <details
      className="answered-questions"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3.5 2.75h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3.5 2.5v-2.5h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" />
          <path d="m5.75 6.75 1.5 1.5 3-3" />
        </svg>
        <span>
          {[count && `已回答 ${count} 个问题`, skipped && `已跳过 ${skipped} 个问题`]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <svg
          className="answered-questions-chevron"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <path d="m6 4 4 4-4 4" />
        </svg>
      </summary>
      <dl>
        {items.map(({ itemId, questions }) =>
          questions.map(({ question, answer }, index) => (
            <div key={JSON.stringify([itemId, index])}>
              <dt dir="auto">{question}</dt>
              {Array.isArray(answer) ? (
                answer.map((value) => (
                  <dd key={value} dir="auto">
                    {value}
                  </dd>
                ))
              ) : (
                <dd dir="auto">{answer ?? "已跳过"}</dd>
              )}
            </div>
          )),
        )}
      </dl>
    </details>
  );
}
