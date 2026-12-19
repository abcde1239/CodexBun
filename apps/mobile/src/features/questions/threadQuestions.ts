import {
  isMobileQuestion,
  questionPlaceholderVersion,
  questionAnswerVersion,
  matchesQuestionAnswers,
  type MobileQuestionSubmission,
  isMobileQuestionAnswer,
  type MobileQuestion,
} from "@codexbun/mobile-protocol/chats";
import type { Binding } from "@codexbun/mobile-protocol/pairing";
import { request, RequestError } from "../../infrastructure/relay/request";
import { RetryLater } from "../../infrastructure/relay/retry";
import { questionsMessages } from "./questions";

type Answer = MobileQuestionSubmission;
export type QuestionView = {
  row?: MobileQuestion;
  remaining?: number;
  disabled: boolean;
  submitting?: boolean;
  notice?: string;
};

const discoveryInterval = 30_000;
// A POST can still settle after leaving a thread. Keep its lock, not the form or answers.
type ActiveWrite = { id: string; result: Promise<void> };
const writes = new WeakMap<Binding, Map<string, ActiveWrite>>();

export function watchQuestions(
  binding: Binding,
  thread: string,
  publish: (view: QuestionView) => void,
  onSettled: () => void,
) {
  const path = `/v1/threads/${encodeURIComponent(thread)}/questions`;
  const versionedPath = `${path}?placeholderVersion=${questionPlaceholderVersion}&questionVersion=${questionAnswerVersion}`;
  const pending = writes.get(binding) ?? new Map<string, ActiveWrite>();
  writes.set(binding, pending);
  let rows: MobileQuestion[] = [];
  const answered = new Set<string>();
  let live = true;
  let verified = false;
  let reading = false;
  let submitting = false;
  let queuedRead = false;
  let generation = 0;
  let uncertain: string | undefined;
  let notice: string | undefined;
  let readIssue = false;
  let delay = discoveryInterval;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function emit() {
    if (live)
      publish({
        row: rows[0],
        remaining: rows.length - 1,
        disabled: !verified || submitting,
        submitting,
        notice: readIssue ? questionsMessages.readFailed : notice,
      });
  }

  function schedule() {
    if (!live || reading || submitting) return;
    if (queuedRead) refresh();
    else timer = setTimeout(refresh, delay);
  }

  function refresh() {
    if (!live) return;
    clearTimeout(timer);
    if (reading || submitting) {
      queuedRead = true;
      return;
    }
    queuedRead = false;
    void read();
  }

  async function read() {
    reading = true;
    const version = generation;
    let settled = false;
    try {
      // A newly mounted watcher must not offer the same request while the old watcher is writing.
      const previousWrite = pending.get(path);
      if (previousWrite) {
        const accepted = await previousWrite.result.then(
          () => true,
          () => false,
        );
        if (!live || version !== generation) return;
        if (accepted) {
          answered.add(previousWrite.id);
          notice = questionsMessages.submitted;
          settled = true;
        } else {
          uncertain = previousWrite.id;
        }
      }
      if (!live || version !== generation) return;
      const value = await request<unknown>(binding, versionedPath);
      if (!live || version !== generation) return;
      if (!Array.isArray(value) || !value.every(isMobileQuestion))
        throw new Error("Invalid questions");
      const ids = new Set(value.map(({ id }) => id));
      if (ids.size !== value.length) throw new Error("Duplicate question batches");
      const removed = rows.some(({ id }) => !ids.has(id));
      settled ||= removed;
      // Keep the card stable if the server changes the order of pending requests.
      const current = value.find(({ id }) => rows[0]?.id === id);
      rows = (current ? [current, ...value.filter(({ id }) => id !== current.id)] : value).filter(
        ({ id }) => !answered.has(id),
      );
      if (uncertain) {
        const stillPending = ids.has(uncertain);
        notice = stillPending ? questionsMessages.stillPending : questionsMessages.noLongerPending;
        settled ||= !stillPending;
        uncertain = undefined;
      } else if (removed) {
        notice = undefined;
      }
      readIssue = false;
      verified = true;
      delay = discoveryInterval;
    } catch (error) {
      if (!live || version !== generation) return;
      verified = false;
      if (error instanceof RequestError && [401, 403, 404, 405].includes(error.status)) {
        rows = [];
        uncertain = undefined;
        notice = undefined;
      }
      readIssue = rows.length > 0 || uncertain !== undefined;
      delay = Math.max(
        Math.min(120_000, delay * 2),
        error instanceof RetryLater ? error.until - Date.now() : 0,
      );
      // Do not override backoff with hints that arrived during the failed read.
      queuedRead = false;
    } finally {
      reading = false;
      if (live && version === generation) {
        emit();
        if (settled) onSettled();
      }
      schedule();
    }
  }

  async function submit(value: Answer) {
    if (!live || !verified || submitting || pending.has(path) || !isMobileQuestionAnswer(value))
      return;
    const row = rows[0];
    if (row?.id !== value.id || !matchesQuestionAnswers(row.questions, value.answers)) return;
    generation++;
    submitting = true;
    notice = undefined;
    clearTimeout(timer);
    const write = request<unknown>(binding, versionedPath, value).then((result) => {
      if (
        result == null ||
        typeof result !== "object" ||
        !("answered" in result) ||
        result.answered !== true
      )
        throw new Error("Invalid answer receipt");
    });
    pending.set(path, { id: value.id, result: write });
    emit();
    try {
      await write;
      if (!live) return;
      answered.add(value.id);
      rows = rows.filter(({ id }) => id !== value.id);
      notice = questionsMessages.submitted;
      onSettled();
    } catch (error) {
      if (!live) return;
      if (error instanceof RequestError && [401, 403, 404, 405].includes(error.status)) {
        rows = [];
        notice = undefined;
      } else {
        uncertain = value.id;
        notice = questionsMessages.checkingAnswer;
      }
    } finally {
      pending.delete(path);
      if (live) {
        verified = false;
        submitting = false;
        emit();
        refresh();
      }
    }
  }

  refresh();
  return {
    refresh,
    submit,
    stop() {
      live = false;
      clearTimeout(timer);
    },
  };
}
