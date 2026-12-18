export type EffectStatus = "confirmed" | "refused" | "unverified";

// A transport acknowledgement does not establish the effect on the target.
export function effectOutcome(status: EffectStatus, observation?: { guidance: string }) {
  return {
    verdict: {
      status,
      ...(observation && { guidance: observation.guidance }),
    },
    ...(status === "unverified" && { do_not_replay: true as const }),
  };
}

// Preserve the action's original receipt when a separate observation is unavailable.
export function withFollowupCaptureError<T extends Record<string, unknown>>(
  receipt: T,
  code: string,
  detail: string,
) {
  return { ...receipt, followup_capture_error: { code, detail } };
}
