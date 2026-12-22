import type { AgentsConcurrencyLimit } from "@shared/settings/agentsConcurrency.ts";
import type { observeRecoverySource } from "../../codex/turns/continuationRecovery.ts";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import type {
  ConversationEvent,
  DesktopConversationEvent,
  InterruptTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import type {
  openConversation,
  TakeSupplementalTurnTerminal,
} from "../../codex/client/conversation.ts";
import type {
  ExecutionRecordSource,
  ExecutionLinks,
  ExecutionTerminal,
} from "../../orchestration/execution/executionRecord.ts";

export type Conversation = Awaited<ReturnType<typeof openConversation>>;
export type SubmissionOrigin = "mobile" | "desktop-child";
export type Submission = {
  references?: ExecutionRecordSource["references"];
  links?: ExecutionLinks;
  recoveredTerminal?: ExecutionRecordSource["recoveredTerminal"];
  origin?: SubmissionOrigin;
  /** Attribution only; routing and permission policy must continue to use origin. */
  executionOrigin?: ExecutionRecordSource["executionOrigin"];
  commit?: () => Promise<void>;
  mobileEvents?: DesktopConversationEvent[];
  refreshMobileHistory?: true;
  firstTextStart?: number;
  firstTextMs?: number;
  workspace: Workspace;
  requestId?: string;
  computerInstruction?: string;
  observeOnly?: boolean;
  computerTurn?: ReturnType<typeof import("./computerTurn.ts").createComputerTurn>;
  conversation?: Conversation;
  turnId?: string;
  terminal?: ExecutionTerminal;
  pendingTerminal?: {
    event: Extract<ConversationEvent, { type: "completed" | "interrupted" }>;
    take: TakeSupplementalTurnTerminal;
  };
  durationMs?: number;
  dispatch?: { row: DurableQueueRow; after?: InterruptTurn };
  resume?: { id: string };
  continueFromTurnId?: string;
  recovery?: ReturnType<typeof observeRecoverySource>;
  agentsConcurrencyLimit?: AgentsConcurrencyLimit;
  resourceHandles?: string[];
  resourceOffsets?: number[];
  editFrom?: SubmitMessage["editFrom"];
};

export function submissionAttachmentDisplay(
  images: string[],
  attachments: readonly import("@shared/composer/attachmentInput.ts").ComposerFileAttachment[],
) {
  return {
    ...(images.length && {
      imageAttachments: images.map((url, index) => ({ name: `附件 ${index + 1}`, index, url })),
    }),
    ...(attachments.length && {
      fileAttachments: attachments.map(({ name }, index) => ({ name, index })),
    }),
  };
}
