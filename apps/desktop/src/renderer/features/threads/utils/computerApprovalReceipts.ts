import type { ComputerApprovalClosed } from "@shared/conversation/conversation";
import { isComputerApprovalReceipt } from "@codexbun/mobile-protocol/computerApproval";

export function mergeComputerApprovalReceipts(
  old?: ComputerApprovalClosed[],
  added?: readonly ComputerApprovalClosed[],
) {
  if (!added?.length) return old;
  const rows = new Map((old ?? []).map((event) => [event.approvalKey, event]));
  for (const event of added)
    if (!rows.has(event.approvalKey) && isComputerApprovalReceipt(event.computerApprovalReceipt))
      rows.set(event.approvalKey, event);
  return rows.size ? [...rows.values()].slice(-32) : undefined;
}
