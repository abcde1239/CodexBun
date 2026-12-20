import type { ComputerApprovalCapability } from "@codexbun/mobile-protocol/computerApproval";
import type { ComputerTarget } from "../../platform/computer/target.ts";
import type { AuthorizeComputerAction, ComputerActionRequest } from "../computer/windowRequest.ts";
import type { DailyWindowId } from "./userProfile/protocol.ts";
export type ComputerPermission = (
  target: string,
  capabilities: ComputerApprovalCapability[],
  command: string,
  signal: AbortSignal,
  options?: {
    binding?: { target: ComputerTarget; revalidate?: () => Promise<void> };
    scope?: string;
    purpose?: string;
    sessionBinding?: ComputerActionRequest["sessionBinding"];
  },
) => ReturnType<AuthorizeComputerAction>;

export type DailyVisualPage = {
  state: "confirmed";
  generation: string;
  instance: string;
  url: string;
  revalidate: (signal: AbortSignal, guard: () => void) => Promise<void>;
  matchesCapture?: (state: Record<string, unknown>) => boolean;
};
export type DailyVisualLookup = (
  window: DailyWindowId,
) => DailyVisualPage | { state: "unverified" } | undefined;
