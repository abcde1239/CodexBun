export type ModelDisplay = { model: string; effort?: string };

export type CcsFootprint = "found" | "not-found" | "unknown";
export type StartupModelIssue =
  | "cli-missing"
  | "cli-unavailable"
  | "login"
  | "handshake"
  | "provider";
export type ComposerCatalog = {
  privateProfile?: true;
  models: ComposerModel[];
  configured?: ModelDisplay;
  ccsMarker?: true;
  startupIssue?: StartupModelIssue;
};
export type ComposerModel = {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
  isDefault: boolean;
};

// Model and effort are thread overrides. Plan is next-message intent, not permission.
export type ReviewTarget =
  | { type: "uncommittedChanges" }
  | { type: "baseBranch"; branch: string }
  | { type: "commit"; sha: string; title?: string | null };
export type TurnOptions = {
  model?: string;
  effort?: string;
  collaborationMode?: "plan";
  review?: ReviewTarget;
};

export type DetachedReviewRequest = {
  workspacePath: string;
  originThreadId: string | null;
  target: ReviewTarget;
};

export type DetachedReviewReceipt = Omit<DetachedReviewRequest, "target"> & {
  requestId: string;
  reviewThreadId: string;
  turnId: string;
};
