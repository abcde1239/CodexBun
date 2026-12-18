import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Progress } from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { watchQuestions, type QuestionView } from "./threadQuestions";
import { questionsMessages } from "./messages/questions";

export function useThreadQuestions({
  binding,
  thread,
  permitted,
  online,
  operation,
  pendingCount,
  onSettled,
}: {
  binding: Binding;
  thread: string;
  permitted: boolean;
  online: boolean;
  operation: string;
  pendingCount: Progress["pendingQuestions"];
  onSettled: () => void;
}) {
  const [view, setView] = useState<{ binding: Binding; thread: string; state: QuestionView }>();
  const watch = useRef<ReturnType<typeof watchQuestions> | null>(null);
  const settled = useEffectEvent(onSettled);
  useEffect(() => {
    if (!permitted) {
      setView(undefined);
      return;
    }
    setView((previous) =>
      previous?.binding === binding && previous.thread === thread
        ? { ...previous, state: { ...previous.state, disabled: true, submitting: false } }
        : undefined,
    );
    if (!online) return;
    const handle = watchQuestions(
      binding,
      thread,
      (state) => setView({ binding, thread, state }),
      () => settled(),
    );
    watch.current = handle;
    return () => {
      watch.current = null;
      handle.stop();
    };
  }, [binding, thread, permitted, online]);

  const lastHint = useRef({ operation, count: pendingCount });
  useEffect(() => {
    const count = pendingCount;
    const previous = lastHint.current;
    if (count === undefined && operation === previous.operation) return;
    lastHint.current = { operation, count };
    const previousCount = previous.operation === operation ? previous.count : undefined;
    if (count !== undefined && count !== previousCount && (count > 0 || (previousCount ?? 0) > 0)) {
      watch.current?.refresh();
    }
  }, [operation, pendingCount]);

  const state =
    permitted && view?.binding === binding && view.thread === thread ? view.state : undefined;
  return {
    state:
      !online && state?.row
        ? { ...state, disabled: true, notice: questionsMessages.answerAfterReconnect }
        : state,
    refresh: () => watch.current?.refresh(),
    submit: (value: Parameters<ReturnType<typeof watchQuestions>["submit"]>[0]) =>
      watch.current?.submit(value),
  };
}
