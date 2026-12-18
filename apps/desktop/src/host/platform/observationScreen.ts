import type { ComputerObservation, DesktopToolRequest } from "./toolContract.ts";
import { projectObservationResult } from "./observationResult.ts";

const maxIdenticalOmissions = 2;

type ScreenRoute = Pick<
  DesktopToolRequest,
  "name" | "threadId" | "turnId" | "computerRecipient" | "computerRecipientSignal"
>;

export function createScreenDelivery(owner: AbortSignal) {
  type Frame = { key: string; image: string; omitted: number; recipientSignal?: AbortSignal };
  let last: Frame | undefined;
  let previousRoute: { key: string; signal?: AbortSignal } | undefined;
  let sequence = 0;
  let delivered = 0;
  function setBaseline(frame: Frame | undefined) {
    if (last?.recipientSignal !== frame?.recipientSignal) {
      last?.recipientSignal?.removeEventListener("abort", clearBaseline);
      frame?.recipientSignal?.addEventListener("abort", clearBaseline, { once: true });
    }
    last = frame;
  }
  function clearBaseline() {
    setBaseline(undefined);
  }
  owner.addEventListener(
    "abort",
    () => {
      clearBaseline();
      previousRoute = undefined;
    },
    { once: true },
  );
  return (observation: ComputerObservation, request: ScreenRoute) => {
    const { screen, image } = observation;
    const recipient = request.computerRecipient;
    const recipientSignal = request.computerRecipientSignal;
    const previous = last;
    const routeKey = JSON.stringify([request.name, recipient?.id, recipient?.sessionId]);
    const routeChanged =
      previousRoute?.key !== routeKey || previousRoute.signal !== recipientSignal;
    previousRoute = { key: routeKey, signal: recipientSignal };
    const ordinal =
      routeChanged || screen !== undefined || image !== undefined ? ++sequence : undefined;
    const track =
      screen !== undefined &&
      screen !== "reset" &&
      !screen.resetAfter &&
      !!recipient?.id &&
      !!recipient.sessionId &&
      !recipientSignal?.aborted &&
      !!image;
    const key =
      track &&
      JSON.stringify([
        request.threadId,
        request.turnId,
        request.name,
        recipient.id,
        recipient.sessionId,
        screen.key,
      ]);
    const identical =
      key &&
      ordinal === delivered + 1 &&
      previous?.key === key &&
      previous.recipientSignal === recipientSignal &&
      previous.image === image &&
      previous.omitted < maxIdenticalOmissions;
    const { result, omitted } = projectObservationResult(
      observation,
      !!identical,
      request.name === "computer_use",
    );
    // Reference the PNG already held by the full response. Repeated omissions keep
    // that original frame rather than retaining a new, equal screenshot string.
    const frame =
      key && image
        ? omitted && previous
          ? { ...previous, omitted: previous.omitted + 1 }
          : { key, image, recipientSignal, omitted: 0 }
        : undefined;
    const confirm =
      ordinal === undefined
        ? undefined
        : () => {
            if (owner.aborted || recipientSignal?.aborted || ordinal <= delivered) return;
            delivered = ordinal;
            setBaseline(frame);
          };
    return { result, confirm, omitted };
  };
}
