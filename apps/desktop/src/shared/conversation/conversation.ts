import type { CheckRef, ProjectCheckEvidence } from "@codexbun/presentation/checks";
import type { QuestionAnswer, QuestionAnswers } from "@codexbun/mobile-protocol/chats";
import type { AgentsConcurrencyLimit } from "../settings/agentsConcurrency.ts";
import type { ComposerFileAttachment, FileAttachmentDisplay } from "../composer/attachmentInput.ts";
import type {
  ComputerApprovalAnswer,
  ComputerApprovalReceipt,
  ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import type { ComputerStepOutcome } from "../computer/computerStepOutcome.ts";
import type { TurnOptions } from "../composer/composerModel.ts";
import type { MainChatPermissionMode } from "../settings/permissions.ts";

export type CommandExecutionStatus = "inProgress" | "completed" | "failed" | "declined";
export type CommandActivity = "read" | "listFiles" | "search";

export type HistoryOutput = { workspacePath: string; threadId: string; ticket: string };
type TimelineItemRef = { threadId: string; turnId: string; itemId: string };

export type AgentMessagePhase = "commentary" | "final_answer";
export type ViewedImageRequest = TimelineItemRef & {
  workspacePath: string;
  path: string;
  receipt: string;
};
export type ToolDetailEvent = TimelineItemRef & {
  imageReceipt?: string;
  computerTool?: true;
  computerReadback?: true;
  computerOutcome?: ComputerStepOutcome;
  restoredPlacement?: "unknown";
  type: "toolDetail";
  toolType:
    | "reasoning"
    | "webSearch"
    | "imageView"
    | "dynamicToolCall"
    | "hook"
    | "review"
    | "planProgress";
  title: string;
  text: string;
  status: "inProgress" | "completed" | "failed" | "unknown";
  delta?: true;
  steps?: { step: string; status: "pending" | "inProgress" | "completed" }[];
};
export type ContextCompactionEvent = TimelineItemRef & {
  type: "contextCompaction";
  status: "running" | "completed" | "unknown";
};

export type CommandExecutionEvent = TimelineItemRef &
  (
    | {
        type: "commandStarted" | "commandCompleted";
        command: string;
        cwd: string;
        status: CommandExecutionStatus;
        // A non-null snapshot replaces any streamed output, including when it is the empty string.
        aggregatedOutput: string | null;
        deferredOutput?: HistoryOutput;
        exitCode: number | null;
        activity?: CommandActivity;
        check?: ProjectCheckEvidence;
        // Display-only project-relative labels; not file handles or citations.
        fileSourceLabels?: readonly string[];
      }
    | { type: "commandOutputDelta"; delta: string }
  );

// MCP timeline metadata is display-only. A completed stage does not imply success.
export type McpToolCallEvent = TimelineItemRef & {
  deferredOutput?: HistoryOutput;
  resources?: { uri: string; name: string; app?: true }[];
  type: "mcpToolCall";
  stage: "started" | "completed";
  server: string;
  tool: string;
  status: "inProgress" | "completed" | "failed" | "unknown";
  detail?: { arguments?: string; result?: string; error?: string };
};

// Display-only collab wait and failure metadata, not a child-thread reference or an action.
export type CollabActivityEvent = TimelineItemRef & {
  type: "collabActivity";
  stage: "started" | "completed";
  tool:
    | "spawnAgent"
    | "sendInput"
    | "resumeAgent"
    | "wait"
    | "closeAgent"
    | "sendMessage"
    | "followupTask"
    | "interruptAgent"
    | "listAgents";
  status: "inProgress" | "completed" | "failed" | "interrupted" | "unknown";
};

export type FileChange = { path: string; diff: string } &
  // The host marks the existing diff string only when it is eligible as literal written text.
  (
    | { operation: "add"; writtenTextSnapshot?: true }
    | { operation: "delete" }
    | { operation: "update"; movePath: string | null }
  );
export type FileChangeStatus = "inProgress" | "completed" | "failed" | "declined";
export type FileChangeEvent = TimelineItemRef & {
  type: "fileChange";
  stage: "started" | "updated" | "completed";
  status: FileChangeStatus;
  changes: FileChange[];
  checksChanged?: readonly CheckRef[];
};

export type FileApprovalRef = TimelineItemRef & { approvalKey: string };
export type FileApprovalEvent = FileApprovalRef &
  (
    | { type: "fileApprovalRequested"; changes: FileChange[]; reason: string | null }
    | { type: "fileApprovalClosed" }
  );
export type CommandApprovalEvent = FileApprovalRef &
  (
    | {
        type: "commandApprovalRequested";
        computerApproval?: ComputerApprovalRequest;
        command: string;
        cwd: string;
        reason: string | null;
        hasRuleSuggestion: boolean;
        allowSession?: boolean;
        similarCommandPrefix?: string[];
      }
    | { type: "commandApprovalClosed"; computerApprovalReceipt?: ComputerApprovalReceipt }
  );
export type ComputerApprovalClosed = Extract<
  CommandApprovalEvent,
  { type: "commandApprovalClosed" }
>;
export type DecideFileApproval = Pick<SubmitMessage, "workspacePath" | "requestId"> &
  FileApprovalRef & { decision: "accept" | "decline" };

export type DecideCommandApproval = Omit<DecideFileApproval, "decision"> & {
  decision: "accept" | "decline" | "acceptForSession" | "allowSimilar";
  computerApproval?: ComputerApprovalAnswer;
};

export type PlanQuestion = {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
  allowOther: boolean;
  placeholder?: string;
  multiSelect?: true;
  allowSkip?: true;
};
export type AnsweredQuestion = {
  itemId: string;
  questions: { question: string; answer: QuestionAnswer }[];
};
export type PlanQuestionRef = TimelineItemRef & { questionKey: string };
export type PlanQuestionEvent = PlanQuestionRef &
  (
    | { type: "planQuestionRequested"; mode?: "plan" | "default"; questions: PlanQuestion[] }
    | { type: "planQuestionClosed"; answered?: AnsweredQuestion }
  );
export type AnswerPlanQuestion = Pick<SubmitMessage, "workspacePath" | "requestId"> &
  PlanQuestionRef & { answers: QuestionAnswers };

export type InterruptTurn = Pick<SubmitMessage, "workspacePath" | "requestId"> &
  Pick<TimelineItemRef, "threadId" | "turnId">;

// Display-only parent/child relationship; never a request to open or operate a thread.
export type ChildThreadsCreatedEvent = Omit<TimelineItemRef, "itemId"> & {
  type: "childThreadsCreated";
  childThreadIds: string[];
};

export type RecoveryStatus = "completed" | "interrupted" | "failed" | "unknown" | "running";

export function turnErrorStatus(event: {
  recoveryStatus?: RecoveryStatus;
  confirmedFailure?: true;
}): Exclude<RecoveryStatus, "running"> {
  if (event.recoveryStatus && event.recoveryStatus !== "running") return event.recoveryStatus;
  return event.confirmedFailure ? "failed" : "unknown";
}

export type TurnConnection = { label: string; detail: string };

export type TurnContextUsage = { used: number; window: number };

export type ConversationEvent =
  | { type: "connection"; threadId: string; turnId: string; connection: TurnConnection }
  | CommandApprovalEvent
  | ToolDetailEvent
  | { type: "stopUnconfirmed"; threadId: string; turnId: string; running: boolean }
  | { type: "editRolledBack"; threadId: string; turnId: string }
  | PlanQuestionEvent
  | (TimelineItemRef & { type: "planDelta" | "plan"; text: string })
  | (TimelineItemRef & { type: "subAgentCompleted"; childThreadId: string })
  | ChildThreadsCreatedEvent
  | GeneratedArtifactEvent
  | FileApprovalEvent
  | FileChangeEvent
  | CommandExecutionEvent
  | McpToolCallEvent
  | ContextCompactionEvent
  | CollabActivityEvent
  | { type: "thread"; threadId: string }
  | {
      type: "turn";
      threadId: string;
      turnId: string;
      startedAtMs?: number;
      fileAttachments?: FileAttachmentDisplay[];
      modelDisplay?: import("../composer/composerModel.ts").ModelDisplay;
    }
  | {
      type: "completed" | "interrupted";
      threadId: string;
      turnId: string;
      durationMs?: number;
      contextUsage?: TurnContextUsage;
    }
  | {
      type: "delta" | "message";
      threadId: string;
      turnId: string;
      itemId?: string;
      text: string;
      phase?: AgentMessagePhase;
    };

/** A bounded PNG snapshot, not a path, remote URL, or filesystem capability. */
export type GeneratedArtifactEvent = TimelineItemRef & {
  type: "generatedArtifact";
  filename: string;
  base64: string;
  width: number;
  height: number;
};

export const CONTINUE_PROMPT = "请从中断处继续完成上一回合的任务。";

// The caller assigns a fresh ID before sending so it can match events even before the acknowledgment.
export type SubmitMessage = {
  // Explicit composer selection, never inferred from message text.
  computerUse?: true;
  // Omitted mode is read-only. This is not a TurnOptions override.
  permissionMode?: MainChatPermissionMode;
  // Required for full-access. Asserts the host-selected thread; null asserts a blank selection.
  expectedThreadId?: string | null;
  // Replaces this turn and its suffix on the selected persistent thread.
  editFrom?: { turnId: string; expectedLastTurnId: string; originalText: string };
  // New registered project main chat only. Leave unset to inherit engine configuration.
  agentsConcurrencyLimit?: AgentsConcurrencyLimit;
  // Explicitly continues the selected thread's latest interrupted turn using CONTINUE_PROMPT.
  continueFromTurnId?: string;
  // Explicitly sends a paused queue row, including one still mounted in the composer.
  // Send its unchanged payload with the permission selected for this manual send.
  recoveredQueueId?: string;
  workspacePath: string;
  requestId: string;
  text: string;
  images?: string[];
  attachments?: ComposerFileAttachment[];
  // Opaque window/project handles for a main turn with accompanying text or images.
  resourceHandles?: string[];
  /** UTF-16 positions in text, in the same order as resourceHandles. */
  resourceOffsets?: number[];
  options?: TurnOptions;
};
export type SteerTurn = InterruptTurn & Pick<SubmitMessage, "text" | "images" | "attachments">;
export type QueueMessage = InterruptTurn &
  Pick<
    SubmitMessage,
    | "text"
    | "images"
    | "attachments"
    | "options"
    | "permissionMode"
    | "computerUse"
    | "resourceHandles"
    | "resourceOffsets"
  > & {
    queuedRequestId: string;
  };
export type CancelQueuedMessage = InterruptTurn & Pick<QueueMessage, "queuedRequestId">;
export type EditQueuedMessage = CancelQueuedMessage &
  ({ action: "edit"; text: string } | { action: "up" | "down" });

export type DesktopConversationEvent = Pick<SubmitMessage, "workspacePath" | "requestId"> & {
  mobileSequence?: number;
  sideChat?: true;
  sideParent?: string;
  /** Host-verified permission mode for a question request. */
  questionPermissionMode?: MainChatPermissionMode;
  event:
    | ConversationEvent
    | ({ type: "mobileSteer"; threadId: string; turnId: string; id: string; text: string } & Pick<
        RestoredTurn,
        "imageAttachments" | "fileAttachments"
      >)
    | ({
        type: "mobileInput";
        computerUse?: true;
        threadId: string;
        text: string;
        editFrom?: SubmitMessage["editFrom"];
      } & Pick<RestoredTurn, "imageAttachments" | "fileAttachments">)
    | {
        type: "error";
        message: string;
        confirmedFailure?: true;
        failureKind?: import("./turnFailureKind.ts").TurnFailureKind;
        durationMs?: number;
        recoveryStatus?: RecoveryStatus;
        submissionRejected?: true;
      }
    | { type: "queuedMessageStarting"; origin: InterruptTurn; after: InterruptTurn }
    | { type: "queuedMessageAbandoned"; origin: InterruptTurn; persistenceUnconfirmed?: true };
};

// A history snapshot is display-only; it carries no actionable server requests.
export type RestoredTurn = {
  historyBefore?: string;
  answeredQuestions?: AnsweredQuestion[];
  /** Start offsets of subsequent user messages within the combined prompt. */
  promptBreaks?: number[];
  /** Number of preceding display events for each corresponding promptBreak. */
  promptEventOffsets?: number[];
  liveReviewRequestId?: string;
  editablePrompt?: true;
  imageAttachments?: { name: string; index: number; url?: string; messageIndex?: number }[];
  fileAttachments?: FileAttachmentDisplay[];
  threadId: string;
  turnId: string;
  prompt: string;
  imageCount?: number;
  resourceLabels?: import("../resources/resourceLabels.ts").ResourceLabel[];
  status: "completed" | "failed" | "interrupted" | "unknown";
  durationMs?: number;
  startedAtMs?: number;
  events: ConversationEvent[];
};
