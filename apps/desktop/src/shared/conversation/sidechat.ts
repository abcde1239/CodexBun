import type { ModelDisplay, TurnOptions } from "../composer/composerModel.ts";
import type {
  AnsweredQuestion,
  CommandApprovalEvent,
  ComputerApprovalClosed,
  FileApprovalEvent,
  GeneratedArtifactEvent,
  PlanQuestionEvent,
} from "./conversation.ts";
import type { MainChatPermissionMode } from "../settings/permissions.ts";

export type SideChatApproval = Extract<
  CommandApprovalEvent | FileApprovalEvent,
  {
    type: "commandApprovalRequested" | "fileApprovalRequested";
  }
>;
export type SideChatQuestion = Extract<PlanQuestionEvent, { type: "planQuestionRequested" }>;
export type SideChatSummary = { files: string[]; servers: string[]; children: string[] };

export type AttachedThreadQuery = { workspacePath: string; parentThreadId: string };
export type AttachedHistoryQuery = AttachedThreadQuery & { threadId: string; before?: string };
export type AttachedThreadSummary = { id: string; title: string };

// The parent is a requested route; only the host may authorize it.
export type SideChatRequest = {
  computerUse?: true;
  workspacePath: string;
  text: string;
  images?: string[];
  attachments?: import("../composer/attachmentInput.ts").ComposerFileAttachment[];
  requestId?: string;
  options?: TurnOptions;
  conversationId?: string;
  permissionMode?: MainChatPermissionMode;
  parentThreadId?: string;
  expectedThreadId?: string | null;
};
export type SideChatProgress = {
  connection?: import("@shared/conversation/conversation.ts").TurnConnection;
  workspacePath: string;
  requestId: string;
  threadId: string;
  turnId?: string;
  text: string;
  generatedArtifacts?: GeneratedArtifactEvent[];
  conversationId?: string;
  approvals?: SideChatApproval[];
  // Full pending set for this turn, including an empty set when the last card closes.
  questions?: SideChatQuestion[];
  // Cumulative successful answers for this turn, keyed by itemId.
  answeredQuestions?: AnsweredQuestion[];
  computerApprovalReceipts?: ComputerApprovalClosed[];
  summary?: SideChatSummary;
};
export type SideChatResult = {
  text: string;
  answeredQuestions?: AnsweredQuestion[];
  computerApprovalReceipts?: ComputerApprovalClosed[];
  generatedArtifacts?: GeneratedArtifactEvent[];
  modelDisplay?: ModelDisplay;
  threadId?: string;
  summary?: SideChatSummary;
};
export const SIDE_CHAT_PROMPT_LIMIT = 32_768;
export const SIDE_CHAT_VISIBLE_TURNS = 24;
