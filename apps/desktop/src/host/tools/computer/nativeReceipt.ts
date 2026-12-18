import type { NativeToolReply } from "../../platform/windows/cua/nativeReply.ts";
import { effectOutcome } from "../observation/outcome.ts";

// Only known categories leave the host, never driver messages, paths, or opaque metadata.
export const selectionReadbackEligible = Symbol("selectionReadbackEligible");
export const selectionPostconditionEligible = Symbol("selectionPostconditionEligible");

const codes = [
  "input_refused",
  "background_unavailable",
  "capture_failed",
  "focus_failed",
  "launch_failed",
  "access_denied",
  "element_not_found",
  "element_stale",
  "stale_element",
  "stale_revision",
  "window_not_found",
  "window_identity_mismatch",
  "invalid_arguments",
  "partial_delivery",
  "delivery_unknown",
  "commit_unknown",
  "unsupported",
  "timeout",
  "permission_denied",
] as const;
const paths = [
  "ax",
  "uia",
  "px",
  "acs",
  "atspi",
  "x11",
  "background",
  "foreground",
  "global_input",
] as const;
const effects = ["confirmed", "refused", "unverifiable", "suspected_noop"] as const;
const statuses = [
  "ok",
  "success",
  "succeeded",
  "completed",
  "confirmed",
  "refused",
  "failed",
  "error",
] as const;

const known = <const T extends readonly string[]>(
  values: T,
  value: unknown,
): T[number] | undefined =>
  typeof value === "string" ? values.find((item) => item === value) : undefined;

export const publicCode = (value: unknown) => known(codes, value);
const publicPath = (value: unknown) => known(paths, value);
const knownEffect = (value: unknown) => known(effects, value);

// These templates carry only a next observation and an intent check. The next
// action still requires a fresh control binding and the normal approval policy.
const semanticRecovery = Object.freeze({
  click: "Use an element click only if the fresh capture identifies the same intended control.",
  type: "Use set_value only if the fresh capture identifies the editable control and replacing its value matches the user's intent.",
  set_value: "Use set_value only if the fresh capture identifies the same editable control.",
});

const foregroundActions = [
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "drag",
  "drag_path",
  "scroll",
  "type",
  "key",
] as const;
const deliveryRoutes = ["route", "path", "delivery_mode"] as const;
const refusalStatuses = ["refused", "failed", "error"] as const;

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function unknownDeliveryCode(value: unknown) {
  return value === "partial_delivery" || (typeof value === "string" && value.includes("unknown"));
}

function conflictsWithRefusal(row: NativeToolReply["state"] | undefined) {
  if (!row) return false;
  return (
    (row.status !== undefined && !known(refusalStatuses, row.status)) ||
    (row.effect !== undefined && row.effect !== "refused") ||
    (row.committed !== undefined && row.committed !== "not_committed") ||
    (row.ok !== undefined && row.ok !== false) ||
    (row.success !== undefined && row.success !== false) ||
    (row.dispatched !== undefined && row.dispatched !== false) ||
    (row.partial !== undefined && row.partial !== false) ||
    (row.delivered_chars !== undefined && row.delivered_chars !== 0) ||
    (row.requested_chars !== undefined && count(row.requested_chars) === undefined) ||
    (row.verified !== undefined && row.verified !== false) ||
    unknownDeliveryCode(row.code) ||
    unknownDeliveryCode(row.reason_code)
  );
}

function consistentClickEvidence(
  row: NativeToolReply["state"] | undefined,
  effect: "confirmed" | "unverifiable",
) {
  if (!row) return true;
  return (
    row.refusal === undefined &&
    row.code === undefined &&
    row.reason_code === undefined &&
    (row.status === undefined ||
      (known(statuses, row.status) !== undefined && !known(refusalStatuses, row.status))) &&
    (row.effect === undefined || row.effect === effect) &&
    (row.committed === undefined || row.committed === "committed") &&
    (row.dispatched === undefined || row.dispatched === true) &&
    (row.partial === undefined || row.partial === false) &&
    (row.ok === undefined || row.ok === true) &&
    (row.success === undefined || row.success === true) &&
    (row.isError === undefined || row.isError === false) &&
    (row.verified === undefined || row.verified === (effect === "confirmed")) &&
    (row.delivery_mode === undefined || row.delivery_mode === "background") &&
    [row.route, row.path].every(
      (route) =>
        route === undefined ||
        // Windows cua-driver 0.73.7 uses this exact route for background AX clicks.
        route === "accessibility" ||
        (publicPath(route) !== undefined && route !== "foreground" && route !== "global_input"),
    ) &&
    row.requested_chars === undefined &&
    row.delivered_chars === undefined
  );
}

export function actionReceipt(
  action: unknown,
  reply: Pick<NativeToolReply, "state" | "refused" | "failed"> &
    Partial<Pick<NativeToolReply, "raw" | "structuredContent">>,
  requestedDelivery?: unknown,
  originalDelivery?: unknown,
) {
  const { state, refused: explicitlyRefused, failed } = reply;
  const verified = typeof state.verified === "boolean" ? state.verified : undefined;
  const outer = reply.raw?.result;
  const refusalRecord = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as NativeToolReply["state"])
      : undefined;
  const structuredRefusal =
    reply.structuredContent === state ? refusalRecord(state.refusal) : undefined;
  const outerRefusal = refusalRecord(outer?.refusal);
  const evidence = [state, outer, structuredRefusal, outerRefusal];
  const routes = deliveryRoutes.flatMap((field) => evidence.map((row) => row?.[field]));
  const reportedGlobal = routes.includes("global_input");
  const reportedForeground = routes.includes("foreground");
  const supportsForeground = foregroundActions.some((item) => item === action);
  const inputAction = supportsForeground || action === "set_value";
  const backgroundRequested =
    requestedDelivery === "background" ||
    (requestedDelivery === undefined && originalDelivery !== "foreground");
  const routeMismatch =
    inputAction && backgroundRequested && (reportedGlobal || reportedForeground);
  const reasonCode =
    publicCode(state.reason_code) ?? (failed ? publicCode(structuredRefusal?.code) : undefined);
  const code = routeMismatch
    ? "background_route_unverified"
    : (publicCode(state.code) ?? reasonCode ?? (failed ? "driver_failed" : undefined));
  const effect = knownEffect(state.effect);
  const commitment = state.committed;
  const committed =
    commitment === "committed" ||
    commitment === "not_committed" ||
    commitment === "unproven" ||
    commitment === "partial" ||
    commitment === "unknown"
      ? commitment
      : undefined;
  const deliveredChars = count(state.delivered_chars);
  const requestedChars = count(state.requested_chars);
  const confirmsEffect = effect === "confirmed" || verified === true;
  const dispatchConflict =
    inputAction && confirmsEffect && evidence.some((row) => row?.dispatched === false);
  const uncertain =
    routeMismatch ||
    dispatchConflict ||
    (state.effect !== undefined && effect === undefined) ||
    (state.status !== undefined && !known(statuses, state.status)) ||
    (commitment !== undefined && committed === undefined) ||
    state.partial === true ||
    code === "partial_delivery" ||
    reasonCode === "partial_delivery" ||
    effect === "unverifiable" ||
    effect === "suspected_noop" ||
    committed === "unknown" ||
    committed === "unproven" ||
    committed === "partial" ||
    (effect === "confirmed" && verified === false) ||
    (deliveredChars !== undefined &&
      requestedChars !== undefined &&
      (deliveredChars > requestedChars ||
        (deliveredChars < requestedChars && (!explicitlyRefused || deliveredChars > 0)))) ||
    unknownDeliveryCode(state.code) ||
    unknownDeliveryCode(state.reason_code) ||
    (explicitlyRefused && evidence.some(conflictsWithRefusal));
  const ok = !failed && !routeMismatch;
  const status =
    explicitlyRefused && !uncertain
      ? "refused"
      : ok && !uncertain && confirmsEffect
        ? "confirmed"
        : "unverified";
  const deliveryMode = (value: unknown) =>
    value === "foreground" || value === "background" ? value : undefined;
  const semanticStep =
    action === "click" || action === "type" || action === "set_value"
      ? semanticRecovery[action]
      : undefined;
  // A receipt is useful for delivery recovery only if the result itself proves no dispatch.
  const cleanBackgroundRefusal =
    inputAction &&
    backgroundRequested &&
    failed &&
    status === "refused" &&
    reply.structuredContent === state &&
    state.refusal === undefined &&
    outer?.refusal === undefined &&
    (state.status === "refused" || effect === "refused") &&
    (code === "background_unavailable" ||
      reasonCode === "background_unavailable" ||
      (action === "click" &&
        state.code === undefined &&
        state.reason_code === undefined &&
        state.dispatched === false &&
        state.committed === "not_committed")) &&
    (committed === "not_committed" || state.dispatched === false) &&
    [state, outer].every((row) => {
      if (!row) return true;
      return (
        (row.code === undefined ||
          row.code === "background_unavailable" ||
          row.code === "input_refused") &&
        (row.reason_code === undefined || row.reason_code === "background_unavailable") &&
        (row.route === undefined || publicPath(row.route) !== undefined) &&
        (row.path === undefined || publicPath(row.path) !== undefined) &&
        (row.delivery_mode === undefined || row.delivery_mode === "background")
      );
    });
  const foregroundRecovery =
    cleanBackgroundRefusal && supportsForeground && originalDelivery === undefined;
  const recovery = cleanBackgroundRefusal && (semanticStep !== undefined || foregroundRecovery);
  const knownNoDispatch =
    status === "refused" && (state.dispatched === false || committed === "not_committed");
  const inspectRefusal = inputAction && status === "refused" && !recovery && !knownNoDispatch;
  const guidance = recovery
    ? [
        "Capture the same window again. Try AX first, or vision if the control is not accessible.",
        semanticStep ??
          "Check whether an equivalent background action can accomplish the same intent.",
        foregroundRecovery
          ? 'If no equivalent background action is suitable and foreground input fits the user\'s intent, send a new call with delivery_mode="foreground" for separate approval. Do not automatically replay the refused action.'
          : "Send any new background action separately through normal approval.",
      ].join(" ")
    : inspectRefusal
      ? "Capture the same window again to check its current state. Dispatch is unknown. Do not replay or escalate based on this receipt. If fresh evidence shows the goal is unmet, consider a separate action within the user’s delivery constraints. Clarify if uncertain."
      : routeMismatch
        ? "The driver reported global or foreground input for a background action. Do not retry or escalate this action."
        : status === "unverified"
          ? "A fresh observation can show the current target state if the window is still available. Do not repeat this action or escalate delivery based on this receipt alone."
          : undefined;
  const outcome = effectOutcome(status, guidance ? { guidance } : undefined);
  return {
    // Keep driver-only dispatch evidence out of the public receipt.
    [selectionPostconditionEligible]:
      action === "click" &&
      ok &&
      !explicitlyRefused &&
      backgroundRequested &&
      ((status === "confirmed" &&
        effect !== "suspected_noop" &&
        effect !== "refused" &&
        evidence.every((row) => consistentClickEvidence(row, "confirmed"))) ||
        (status === "unverified" &&
          effect === "unverifiable" &&
          evidence.every((row) => consistentClickEvidence(row, "unverifiable")))),
    [selectionReadbackEligible]:
      ok &&
      status !== "refused" &&
      !explicitlyRefused &&
      effect !== "refused" &&
      !evidence.some(
        (row) =>
          row?.partial === true ||
          row?.dispatched === false ||
          row?.committed === "partial" ||
          row?.committed === "not_committed" ||
          row?.code === "partial_delivery" ||
          row?.reason_code === "partial_delivery",
      ) &&
      !(
        deliveredChars !== undefined &&
        requestedChars !== undefined &&
        deliveredChars !== requestedChars
      ),
    ...outcome,
    ...(inspectRefusal && { do_not_replay: true as const }),
    ok,
    action,
    code,
    reason_code: reasonCode,
    ...(inspectRefusal && { dispatch: "unknown" as const }),
    message:
      explicitlyRefused && !uncertain
        ? "The driver refused the action."
        : status === "confirmed"
          ? "The driver confirmed the action."
          : "The driver could not verify the outcome.",
    verified: routeMismatch || dispatchConflict ? undefined : verified,
    effect: routeMismatch || dispatchConflict ? "unverifiable" : effect,
    committed,
    path: reportedGlobal
      ? "global_input"
      : routeMismatch && reportedForeground
        ? "foreground"
        : publicPath(state.path ?? state.route),
    degraded: typeof state.degraded === "boolean" ? state.degraded : undefined,
    delivery_mode: deliveryMode(state.delivery_mode),
    requested_delivery_mode: deliveryMode(requestedDelivery),
    delivered_chars: deliveredChars,
    requested_chars: requestedChars,

    verdict: {
      ...outcome.verdict,
      recommended:
        status === "confirmed"
          ? "continue"
          : status === "unverified" || recovery || inspectRefusal
            ? "capture"
            : "review_refusal",
    },
  };
}
