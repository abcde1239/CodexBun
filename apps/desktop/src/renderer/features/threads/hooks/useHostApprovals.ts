import { useSyncExternalStore } from "react";
import {
  hostApprovalSnapshot,
  subscribeHostApprovals,
} from "@renderer/services/platform/hostApprovals";

export function useHostApprovals() {
  return useSyncExternalStore(subscribeHostApprovals, hostApprovalSnapshot, hostApprovalSnapshot);
}
