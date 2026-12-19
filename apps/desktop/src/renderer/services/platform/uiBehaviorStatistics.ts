// Reserved renderer-only contract; there is no producer, RPC, or storage binding.
export type StableControlId = "settings.about" | "settings.updates.check" | "settings.releaseNotes";

export interface UiBehaviorStatistics {
  readonly activationCounts?: Readonly<Partial<Record<StableControlId, number>>>;
}
