import { MAX_COMPUTER_TEXT_BYTES, type ComputerObservation } from "./toolContract.ts";

export type ObservationContentItems = [
  { type: "inputText"; text: string },
  { type: "inputImage"; imageUrl: string }?,
];

const screenGuidance =
  "Same screenshot; use the current controls. Matching pixels do not verify any action.";

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
}

function compactNativeCapture(payload: Record<string, unknown>) {
  if (
    (payload.mode !== "som" && payload.mode !== "vision") ||
    !Array.isArray(payload.elements) ||
    !Array.isArray(payload.observations)
  )
    return false;
  // Indexed controls carry identity and geometry. Unindexed role/label pairs have
  // neither: keep the first occurrence, unless an indexed control already has it.
  function key(value: unknown) {
    const entry = record(value);
    return entry && typeof entry.role === "string" && typeof entry.label === "string"
      ? JSON.stringify([entry.role, entry.label])
      : undefined;
  }
  const seen = new Set(payload.elements.map(key));
  const observations = payload.observations.filter((value: unknown) => {
    const pair = key(value);
    if (!pair) return true;
    if (seen.has(pair)) return false;
    seen.add(pair);
    return true;
  });
  if (observations.length === payload.observations.length) return false;
  payload.observations = observations;
  return true;
}

function projectScreenText(text: string, identical: boolean, native: boolean) {
  try {
    const payload = record(JSON.parse(text));
    if (!payload) return;
    const compact = native && compactNativeCapture(payload);
    if (identical) {
      if (!native && payload.action === "capture_screenshot" && payload.attached === true)
        payload.attached = false;
      if (Array.isArray(payload.results)) {
        for (const result of payload.results) {
          const entry = record(result);
          const value = record(entry?.value);
          if (entry?.action === "capture_screenshot" && value?.attached === true)
            value.attached = false;
        }
      }
      payload.screen_unchanged = true;
      payload.screen_guidance = screenGuidance;
    }
    if (!identical && !compact) return;
    const updated = JSON.stringify(payload);
    if (Buffer.byteLength(updated) <= MAX_COMPUTER_TEXT_BYTES) return updated;
  } catch {
    // Keep the original text and image if they cannot carry an omission notice.
  }
}

// Image capability belongs at this projection boundary if the main model ever cannot
// receive a frame. A missing image for that reason must never claim matching pixels.
export function projectObservationResult(
  observation: ComputerObservation,
  identical: boolean,
  native = false,
) {
  const { text, image } = observation;
  const projected =
    image && (identical || native) ? projectScreenText(text, identical, native) : undefined;
  const omitted = identical && projected !== undefined;
  const contentItems: ObservationContentItems = [{ type: "inputText", text: projected ?? text }];
  if (image && !omitted) contentItems[1] = { type: "inputImage", imageUrl: image };
  return { result: { success: true as const, contentItems }, omitted };
}
