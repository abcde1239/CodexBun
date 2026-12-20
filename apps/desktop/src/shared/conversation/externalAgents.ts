export type AgentProfile = {
  id: string;
  name: string;
  address: string;
  protocol: "1.0" | "0.3";
  streaming: boolean;
};
export type ExternalSettings = { enabled: boolean; profiles: AgentProfile[] };
export type AgentConfigAction =
  | { action: "list" }
  | { action: "toggle"; enabled: boolean }
  | { action: "add"; address: string; bearer: string }
  | { action: "remove" | "check"; id: string };
export type AgentScope = { workspacePath: string; parentThreadId: string };
export type ExternalAction = AgentScope &
  (
    | { action: "list" }
    | { action: "prepare"; profileId: string; text: string; previousId?: string }
    | { action: "confirm"; ticket: string }
    | { action: "get" | "cancel" | "forget"; id: string }
  );
export type AgentRow = {
  delegationId: string;
  profileId: string;
  name: string;
  task?: string;
  preview?: string;
  result?: { text: string; truncated: boolean };
  state:
    | "running"
    | "completed"
    | "failed"
    | "interrupted"
    | "unknown"
    | "waiting-input"
    | "waiting-auth";
  canContinue: boolean;
  canCheck: boolean;
  recovered?: boolean;
  cancelRequested: boolean;
};
export type AgentReply = { rows: AgentRow[]; ticket?: string };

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
