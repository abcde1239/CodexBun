export interface BotConversation {
  readonly kind: "direct" | "group";
  readonly id: string;
  readonly topicId?: string;
}

export interface BotMessage {
  readonly channelId: string;
  /** Stable within the channel instance across redelivery. */
  readonly eventId: string;
  readonly conversation: BotConversation;
  readonly sender: { readonly id: string; readonly displayName?: string };
  /** Whether the channel confirmed a mention of this bot; absent means unknown. */
  readonly mentioned?: boolean;
  readonly text: string;
}

export interface BotDelivery {
  readonly channelId: string;
  /** Caller-generated correlation ID; provider deduplication is not implied. */
  readonly deliveryId: string;
  readonly conversation: BotConversation;
  /** The inbound event this delivery replies to, within the same channel. */
  readonly replyToEventId?: string;
  readonly text: string;
}

export type BotDeliveryReceipt = {
  readonly channelId: string;
  readonly deliveryId: string;
} & (
  | { readonly status: "accepted"; readonly messageId?: string }
  | { readonly status: "rejected" }
  | { readonly status: "unknown" }
);

export interface BotChannel {
  /** Identifies a configured channel instance, including an in-app channel. */
  readonly id: string;
  /** Yields messages after verifying the incoming transport and channel instance. */
  receive(signal: AbortSignal): AsyncIterable<BotMessage>;
  /** Idempotently confirms an event as consumed after the caller has recorded it. */
  acknowledge(eventId: string): Promise<void>;
  /** Acceptance is channel-level. If it cannot be determined after dispatch, return unknown. */
  send(delivery: BotDelivery, signal: AbortSignal): Promise<BotDeliveryReceipt>;
}
