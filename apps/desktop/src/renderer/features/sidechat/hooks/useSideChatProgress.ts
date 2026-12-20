import { recordRetry, type RetryHistory } from "@renderer/features/threads/utils/retryHistory";
import { useLayoutEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { subscribeSideChatProgress } from "@renderer/services/conversations/sidechatProgress";
import { resetSideChat } from "@renderer/services/conversations/sidechat";
import type {
  GeneratedArtifactEvent,
  RestoredTurn,
  ComputerApprovalClosed,
} from "@shared/conversation/conversation";
import type {
  SideChatApproval,
  SideChatQuestion,
  SideChatSummary,
} from "@shared/conversation/sidechat";
import { mergeComputerApprovalReceipts } from "@renderer/features/threads/utils/computerApprovalReceipts";
import { mergeAnsweredQuestions } from "@renderer/features/threads/utils/answeredQuestions";

export type SideChatTurn = Pick<
  RestoredTurn,
  "imageAttachments" | "fileAttachments" | "answeredQuestions"
> & {
  prompt: string;
  computerUse?: boolean;
  reply: string;
  connection?: import("@shared/conversation/conversation.ts").TurnConnection;
  retryHistory?: RetryHistory;
  id: number;
  started?: number;
  restoredStatus?: RestoredTurn["status"];
  sourceTurnId?: string;
  elapsed?: number;
  generatedArtifacts?: GeneratedArtifactEvent[];
  computerApprovalReceipts?: ComputerApprovalClosed[];
  questions?: SideChatQuestion[];
};

type Options = {
  workspacePath: string;
  conversationId?: string;
  lastTurnId: number;
  confirmThread: (id: string) => void;
  setSummary: Dispatch<SetStateAction<SideChatSummary>>;
  setApprovals: Dispatch<SetStateAction<SideChatApproval[]>>;
  setTurns: Dispatch<SetStateAction<SideChatTurn[]>>;
};

export function useSideChatProgress({
  workspacePath,
  conversationId,
  lastTurnId,
  confirmThread,
  setSummary,
  setApprovals,
  setTurns,
}: Options) {
  // Reopened tabs retain turn IDs; new progress must never overwrite a cached turn.
  const operation = useRef(lastTurnId);
  const activeRequest = useRef<{
    requestId: string;
    id: number;
    threadId?: string;
    turnId?: string;
  } | null>(null);
  const mountVersion = useRef(0);
  useLayoutEffect(() => {
    const version = ++mountVersion.current;
    const unsubscribe = subscribeSideChatProgress((message) => {
      const target = activeRequest.current;
      if (
        !target ||
        target.requestId !== message.requestId ||
        workspacePath !== message.workspacePath ||
        conversationId !== message.conversationId
      )
        return;
      if (
        (target.threadId !== undefined && target.threadId !== message.threadId) ||
        (target.turnId !== undefined && target.turnId !== message.turnId)
      )
        return;
      target.threadId = message.threadId;
      if (message.turnId === undefined) {
        if (conversationId) confirmThread(message.threadId);
        return;
      }
      target.turnId = message.turnId;
      if (conversationId) {
        confirmThread(message.threadId);
        if (message.summary) setSummary(message.summary);
        if (message.approvals)
          setApprovals(
            message.approvals.filter(
              (approval) =>
                approval.threadId === message.threadId && approval.turnId === message.turnId,
            ),
          );
      }
      setTurns((rows) =>
        rows.map((row) =>
          row.id === target.id
            ? {
                ...row,
                reply: message.text,
                connection: message.connection,
                retryHistory: message.connection
                  ? recordRetry(row.retryHistory, message.connection, row.connection)
                  : row.retryHistory,
                generatedArtifacts: message.generatedArtifacts ?? row.generatedArtifacts,
                computerApprovalReceipts: mergeComputerApprovalReceipts(
                  row.computerApprovalReceipts,
                  message.computerApprovalReceipts,
                ),
                answeredQuestions: mergeAnsweredQuestions(
                  row.answeredQuestions,
                  message.answeredQuestions,
                ),
                questions:
                  message.questions?.filter(
                    (question) =>
                      question.threadId === message.threadId && question.turnId === message.turnId,
                  ) ?? row.questions,
              }
            : row,
        ),
      );
    });
    return () => {
      unsubscribe();
      if (conversationId)
        queueMicrotask(() => {
          if (mountVersion.current === version)
            void Promise.resolve(resetSideChat(workspacePath, conversationId, true)).catch(
              () => {},
            );
        });
      activeRequest.current = null;
      ++operation.current;
    };
  }, [workspacePath, conversationId, confirmThread, setSummary, setApprovals, setTurns]);
  return { operation, activeRequest };
}
