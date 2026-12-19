import type { ChildThreadRoute } from "@shared/workspace/workspace";
import type { DesktopConversationEvent } from "@shared/conversation/conversation";
import { subscribeConversation } from "@renderer/services/platform/electrobun";
import { readWithTransportRetry } from "@renderer/services/conversations/readWithTransportRetry";
import { useEffect, useState, type Dispatch } from "react";
import { getConversationHistory } from "@renderer/services/conversations/conversation";
import type { ChatState, ChatAction } from "../state/chatState";

async function readAfterEdit<T>(read: () => Promise<T>, current: () => boolean) {
  for (const delay of [250, 750, 1500, 2500]) {
    try {
      return await read();
    } catch (error) {
      if (
        !current() ||
        !(error instanceof Error) ||
        !error.message.includes("Workspace is busy or no longer selected")
      )
        throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (!current()) throw error;
    }
  }
  return read();
}

export function useThreadHistory(
  workspacePath: string,
  history: ChatState["history"],
  foreground: boolean,
  navigationPending: boolean,
  dispatch: Dispatch<ChatAction>,
  recoveryRequest?: string,
  expectedThreadId?: string,
  afterEdit = false,
) {
  const attempt = history.status === "loading" ? history.attempt : undefined;
  const [checkedRequest, setCheckedRequest] = useState<string>();
  const available = foreground && !navigationPending;
  useEffect(() => {
    if (
      !available ||
      history.status !== "ready" ||
      !recoveryRequest ||
      checkedRequest === recoveryRequest
    )
      return;
    // Auto-check once per ambiguous live submission, never poll reconstructed history.
    const timer = setTimeout(() => {
      setCheckedRequest(recoveryRequest);
      dispatch({ type: "refreshOutcome" });
    }, 350);
    return () => clearTimeout(timer);
  }, [available, history.status, recoveryRequest, checkedRequest, dispatch]);

  useEffect(() => {
    if (!available || attempt === undefined) return;
    let current = true;
    const readAttempt = attempt;
    const incoming: DesktopConversationEvent[] = [];
    const unsubscribe = subscribeConversation((message) => {
      if (
        message.workspacePath === workspacePath &&
        !message.sideChat &&
        (message.mobileSequence !== undefined || message.event.type === "mobileInput") &&
        (!expectedThreadId ||
          !("threadId" in message.event) ||
          message.event.threadId === expectedThreadId)
      )
        incoming.push(message);
    });
    async function read() {
      let modelDisplay: import("@shared/composer/composerModel").ModelDisplay | undefined;
      let threadId: string | undefined;
      let childRoute: ChildThreadRoute | undefined;
      let replay: DesktopConversationEvent[] = [];
      const turns = await getConversationHistory(
        workspacePath,
        (v) => {
          modelDisplay = v;
        },
        (v) => {
          threadId = v;
        },
        (events) => {
          replay = events;
        },
        (value) => {
          childRoute = value;
        },
      );
      if (
        expectedThreadId &&
        ((threadId && threadId !== expectedThreadId) ||
          turns.some((turn) => turn.threadId !== expectedThreadId))
      )
        throw new Error("返回的记录不属于当前对话。");
      return { turns, threadId, modelDisplay, replay, childRoute };
    }
    const readHistory = () => readWithTransportRetry(read, () => current);
    void (afterEdit ? readAfterEdit(readHistory, () => current) : readHistory()).then(
      (result) => {
        unsubscribe();
        if (!current) return;
        dispatch({ type: "historyLoaded", workspacePath, attempt: readAttempt, ...result });
        const request = result.replay[0]?.requestId;
        const sequence = result.replay.at(-1)?.mobileSequence ?? -1;
        const restored = new Set(result.turns.map((turn) => turn.turnId));
        const alreadyRestored = new Set(
          incoming
            .filter(({ event }) => "turnId" in event && restored.has(event.turnId))
            .map(({ requestId }) => requestId),
        );
        for (const message of result.replay) dispatch({ type: "receive", message });
        for (const message of incoming) {
          if (
            message.requestId === request
              ? (message.mobileSequence ?? 0) <= sequence
              : alreadyRestored.has(message.requestId)
          )
            continue;
          dispatch({ type: "receive", message });
        }
      },
      (cause: unknown) => {
        unsubscribe();
        if (current)
          dispatch({
            type: "historyFailed",
            workspacePath,
            attempt: readAttempt,
            message: cause instanceof Error ? cause.message : String(cause),
          });
      },
    );
    return () => {
      unsubscribe();
      current = false;
    };
  }, [workspacePath, attempt, available, dispatch, expectedThreadId, afterEdit]);
  return !recoveryRequest || checkedRequest === recoveryRequest;
}
