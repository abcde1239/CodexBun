import type { ChildTask } from "./childThreadStatus.ts";
import type { OutputFileReference } from "../resources/contextReference.ts";
import type { DelegationRequest } from "./delegation.ts";
export type AgentProfile = {
  id: string;
  name: string;
  address: string;
  protocol: "1.0" | "0.3";
  streaming: boolean;
  /** Explicit opt-in to retain bounded excerpts of future exchanges on this device. */
  retainHistory?: true;
  /** Bounded, untrusted Agent Card labels cached on add or explicit check. */
  skillNames?: string[];
};
export type ExternalSettings = { enabled: boolean; profiles: AgentProfile[] };
export type AgentConfigAction =
  | { action: "list" }
  | { action: "toggle"; enabled: boolean }
  | { action: "add"; address: string; bearer: string }
  | { action: "remove" | "check"; id: string }
  | { action: "retainHistory"; id: string; enabled: boolean };
export type AgentScope = { workspacePath: string; parentThreadId: string };
// Loopback is a disclosure boundary, not a claim that the peer can open this project.
export function allowsLocalPathSharing(address: string) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(address);
}
export type ExternalAction = AgentScope &
  (
    | { action: "list"; detailId?: string }
    | ({ action: "prepare"; profileId: string; output?: OutputFileReference } & DelegationRequest)
    | { action: "confirm"; ticket: string }
    | { action: "get" | "cancel" | "forget"; id: string }
  );
export type PriorExchange = { task?: string; answer?: string; partial: boolean };
export type AgentRow = Pick<ChildTask, "task" | "preview" | "result"> &
  Required<Pick<ChildTask, "name">> & {
    delegationId: string;
    previousId?: string;
    earlier?: PriorExchange[];
    profileId: string;
    state: ChildTask["state"] | "waiting-input" | "waiting-auth";
    canContinue: boolean;
    canCheck: boolean;
    recovered?: boolean;
    /** Saved observation, not current state or authority to continue or cancel. */
    historical?: true;
    /** `task` is a display-only prompt excerpt restored from local history. */
    savedExcerpt?: true;
    unverified?: boolean;
    cancelRequested: boolean;
  };
export type AgentReply = {
  cancelOutcome?: "local-stop" | "cancel-requested" | "not-sent";
  rows: AgentRow[];
  ticket?: string;
  delegationId?: string;
  preview?: string;
  staleReference?: true;
};

export type InboundAction = { session: string } & (
  | { action: "start"; workspacePath: string; background?: boolean; multiTurn?: boolean }
  | { action: "attach"; workspacePath: string }
  | { action: "detach" }
  | { action: "grant"; name: string }
  | { action: "revoke" | "copyPeer"; id: string }
  | { action: "status" | "stop" | "copy" }
  | { action: "cancel"; id: string }
);
export type InboundStatus = {
  background?: boolean;
  multiTurn?: boolean;
  peers?: { id: string; name: string }[];
  history?: InboundActivity[];
  address?: string;
  rows?: InboundActivity[];
  protocolRejections?: number;
};
export type InboundFailure =
  | import("./turnFailureKind.ts").TurnFailureKind
  | "startup"
  | "configuration"
  | "isolation"
  | "connection"
  | "turn"
  | "receipt"
  | "output"
  | "execution";
export type InboundActivity = {
  peerId?: string;
  failure?: InboundFailure;
  id: string;
  startedAt: number;
  finishedAt?: number;
  state:
    | "interrupted"
    | "approval"
    | "working"
    | "canceling"
    | "completed"
    | "canceled"
    | "rejected"
    | "failed"
    | "timeout";
};
