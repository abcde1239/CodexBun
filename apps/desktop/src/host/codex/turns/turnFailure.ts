import type { TurnFailureKind } from "../../../shared/conversation/turnFailureKind.ts";

// Only a terminal engine receipt may classify a turn as failed rather than unknown.
export class ConfirmedTurnFailure extends Error {
  readonly durationMs?: number;
  readonly failureKind?: TurnFailureKind;

  constructor(message: string, durationMs?: number, failureKind?: TurnFailureKind) {
    super(message);
    this.durationMs = durationMs;
    this.failureKind = failureKind;
  }
}

export class ConversationProviderMismatch extends Error {}

export class ComputerSelectionUnavailable extends Error {
  constructor() {
    super("电脑操控已关闭或会话已切换。");
  }
}
