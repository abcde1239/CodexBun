import { turnStatus as messages } from "../locale";
import type { ChatState } from "../state/chatState";
import { formatTurnDuration } from "./formatTurnDuration";

export function isTurnActivityBlocked(turn: ChatState["turns"][number]) {
  return (
    turn.stop?.status === "requested" ||
    turn.approvals.length > 0 ||
    Boolean(turn.planQuestions?.length)
  );
}

export function statusLabel(turn: ChatState["turns"][number] | undefined) {
  if (turn?.status === "interrupted" && turn.interruptedExternally)
    return turn.durationMs === undefined
      ? "回复已中断"
      : `回复已中断，已用时 ${formatTurnDuration(turn.durationMs)}`;
  if (turn?.status === "interrupted")
    return turn.durationMs === undefined
      ? messages.stopped
      : messages.stoppedAfter(formatTurnDuration(turn.durationMs));
  if (turn?.status !== "pending") return "";
  if (turn.stop?.status === "requested") return messages.stopping;
  if (turn.planQuestions?.some((request) => request.mode === "default"))
    return messages.waitingForAnswer;
  if (turn.planQuestions?.length) return messages.waitingForPlanAnswer;
  if (turn.approvals.some((approval) => approval.type === "commandApprovalRequested"))
    return messages.waitingForCommandApproval;
  return turn.approvals.length
    ? messages.waitingForFileApproval
    : (turn.computerProgress ?? messages.processing);
}
