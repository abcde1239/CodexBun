import type { TurnOptions } from "../composer/composerModel.ts";
import type { InterruptTurn } from "./conversation.ts";

export type DurableQueueRow = {
  id: string;
  origin: InterruptTurn;
  text: string;
  images: string[];
  attachments?: import("../composer/attachmentInput.ts").ComposerFileAttachment[];
  options?: TurnOptions;
};

// A paused backup is not a promise that the row can survive a process exit.
export type RecoveredQueueRow = DurableQueueRow & { persistenceUnconfirmed?: true };
