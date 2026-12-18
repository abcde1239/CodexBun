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
