export type ComputerTarget = {
  /** Per-session instance, never a window title or app name. */
  id: string;
  label: string;
  /** Verified application identity or exact browser profile and origin. */
  stableId?: string;
  /** Current account/document where the adapter can verify it. */
  contextId?: string;
};
