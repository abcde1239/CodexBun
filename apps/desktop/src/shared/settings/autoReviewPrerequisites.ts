export type AutoReviewPrerequisites = {
  available: false;
  reason:
    | "unsupported-platform"
    | "unsupported-engine-version"
    | "timed-out"
    | "unknown"
    | "sandbox-not-elevated"
    | "notConfigured"
    | "updateRequired"
    | "execution-boundary-unverified";
};
