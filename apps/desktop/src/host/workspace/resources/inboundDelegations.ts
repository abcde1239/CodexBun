import type { InboundExecutor } from "../../orchestration/delegation/inboundTasks.ts";
import { runInboundTextTurn } from "../../codex/turns/inboundTextTurn.ts";
import type { HostChoice } from "@shared/conversation/hostApproval.ts";

export type InboundApproval = (
  text: string,
  signal: AbortSignal,
  peerId?: string,
) => Promise<HostChoice>;
export function inboundDelegations(
  current: () => boolean,
  approve: InboundApproval,
  binary?: string,
) {
  let pending: string | undefined;
  const execute: InboundExecutor = async ({ id, text, signal, peerId }) => {
    if (signal.aborted || !current()) return { state: "canceled" };
    pending = id;
    try {
      // The shared window approval owns the one-shot ID, dismissal and timeout.
      const decision = await approve(text, signal, peerId);
      pending = undefined;
      if (signal.aborted || !current()) return { state: "canceled" };
      if (decision !== "once") return { state: "rejected" };
      // Use the exact approved input in a fresh isolated engine, even when it includes history.
      const result = await runInboundTextTurn(text, signal, binary);
      if (signal.aborted || !current()) return { state: "canceled" };
      return "text" in result
        ? { state: "completed", text: result.text }
        : { state: "failed", failure: result.failure };
    } catch {
      return { state: signal.aborted ? "canceled" : "failed" };
    } finally {
      pending = undefined;
    }
  };
  return { execute, awaiting: () => pending };
}
