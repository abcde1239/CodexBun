import type { ConversationEvent } from "@shared/conversation/conversation.ts";
import { observeExecutionTerminal, type MutableExecutionTerminalFacts } from "./executionRecord.ts";
import { observeExecutionReference, type ExecutionReferences } from "./executionReferences.ts";
import { firstTextElapsed } from "./firstText.ts";

export type MutableExecutionObservation = MutableExecutionTerminalFacts & {
  conversation?: Readonly<{ threadId: string }>;
  turnId?: string;
  firstTextStart?: number;
  firstTextMs?: number;
  references?: ExecutionReferences;
};

/** Observe verified conversation events after the lane has checked ownership. */
export function observeExecutionEvent(
  submission: MutableExecutionObservation,
  event: ConversationEvent,
): "bound" | "terminal" | "firstText" | undefined {
  if (event.threadId !== submission.conversation?.threadId) return;
  switch (event.type) {
    case "turn":
      if (submission.turnId !== undefined) return;
      submission.turnId = event.turnId;
      return "bound";
    case "completed":
    case "interrupted":
      if (submission.turnId === event.turnId && observeExecutionTerminal(submission, event))
        return "terminal";
      return;
    case "delta":
    case "message": {
      if (submission.turnId !== event.turnId || submission.terminal !== undefined) return;
      const elapsed = firstTextElapsed(submission.firstTextStart, event);
      const existing = event.itemId ? submission.references?.items?.get(event.itemId) : undefined;
      if (event.itemId && (!existing || existing.type === "subAgentActivity"))
        submission.references = observeExecutionReference(submission.references, event);
      if (elapsed === undefined) return;
      submission.firstTextMs = elapsed;
      submission.firstTextStart = undefined;
      return "firstText";
    }
    default:
      if ("turnId" in event && submission.turnId === event.turnId) {
        const refs = observeExecutionReference(submission.references, event);
        if (refs !== submission.references) submission.references = refs;
      }
  }
}
