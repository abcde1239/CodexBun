import type { ChildTask } from "@shared/conversation/childThreadStatus.ts";
// Protocol-independent input. The workspace translates provider receipts at its boundary.
type ExternalObservation = {
  state:
    | "message"
    | "submitted"
    | "working"
    | "input-required"
    | "auth-required"
    | "completed"
    | "canceled"
    | "failed"
    | "rejected"
    | "unknown";
  text: string;
  turnEnded: boolean;
  confirmation?: "reply" | "query" | "unconfirmed";
  cancelRequested?: boolean;
};

// Reuse the child summary vocabulary, never its native thread or control handles.
export type ExternalChild = Pick<ChildTask, "name" | "task" | "preview" | "result"> & {
  source: "a2a";
  delegationId: string;
  parentThreadId: string;
  state: ChildTask["state"] | "waiting-input" | "waiting-auth";
  remoteState: ExternalObservation["state"];
  confirmation: NonNullable<ExternalObservation["confirmation"]> | "streaming";
  cancelRequested: boolean;
};
function displayState({ state, turnEnded }: ExternalObservation): ExternalChild["state"] {
  switch (state) {
    case "message":
    case "completed":
      return "completed";
    case "canceled":
      return "interrupted";
    case "failed":
    case "rejected":
      return "failed";
    case "input-required":
      return turnEnded ? "waiting-input" : "running";
    case "auth-required":
      return turnEnded ? "waiting-auth" : "running";
    case "unknown":
      return "unknown";
    default:
      return "running";
  }
}
export function externalChild(
  identity: Pick<ExternalChild, "delegationId" | "parentThreadId" | "name" | "task">,
  value: ExternalObservation,
): ExternalChild {
  const text = value.text.trim();
  const state = displayState(value);
  return {
    ...identity,
    source: "a2a",
    state,
    remoteState: value.state,
    confirmation: value.confirmation ?? "streaming",
    cancelRequested: !!value.cancelRequested,
    ...(text ? { preview: text.slice(0, 240) } : {}),
    ...(text && value.turnEnded && (state === "completed" || state === "waiting-input")
      ? { result: { text: text.slice(0, 16384), truncated: text.length > 16384 } }
      : {}),
  };
}
