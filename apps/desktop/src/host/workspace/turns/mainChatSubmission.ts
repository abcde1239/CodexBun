import type { AgentsConcurrencyLimit } from "@shared/settings/agentsConcurrency.ts";
import type { observeRecoverySource } from "../../codex/turns/continuationRecovery.ts";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import type {
  DesktopConversationEvent,
  InterruptTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import type { openConversation } from "../../codex/client/conversation.ts";

export type Conversation = Awaited<ReturnType<typeof openConversation>>;
export type SubmissionOrigin = "mobile" | "desktop-child";
export type Submission = {
  origin?: SubmissionOrigin;
  commit?: () => Promise<void>;
  mobileEvents?: DesktopConversationEvent[];
  refreshMobileHistory?: true;
  firstTextStart?: number;
  workspace: Workspace;
  requestId?: string;
  computerInstruction?: string;
  observeOnly?: boolean;
  computerTurn?: ReturnType<typeof import("./computerTurn.ts").createComputerTurn>;
  conversation?: Conversation;
  turnId?: string;
  terminal?: "completed" | "interrupted";
  dispatch?: { row: DurableQueueRow; after?: InterruptTurn };
  resume?: { id: string };
  continueFromTurnId?: string;
  recovery?: ReturnType<typeof observeRecoverySource>;
  agentsConcurrencyLimit?: AgentsConcurrencyLimit;
  resourceHandles?: string[];
  resourceOffsets?: number[];
  editFrom?: SubmitMessage["editFrom"];
};
