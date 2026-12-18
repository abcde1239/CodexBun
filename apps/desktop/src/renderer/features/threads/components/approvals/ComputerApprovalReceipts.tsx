import type { ComputerApprovalClosed } from "@shared/conversation/conversation";
import { computerApprovalReceiptLabel } from "@codexbun/presentation/computerApproval";

export function ComputerApprovalReceipts({ items }: { items?: readonly ComputerApprovalClosed[] }) {
  const receipts = items?.flatMap(({ approvalKey, computerApprovalReceipt }) =>
    computerApprovalReceipt ? [{ approvalKey, receipt: computerApprovalReceipt }] : [],
  );
  if (!receipts?.length) return null;
  return (
    <details className="computer-approval-receipts">
      <summary>电脑审批 · {receipts.length} 项</summary>
      {receipts.map(({ approvalKey, receipt }) => (
        <p key={approvalKey}>{computerApprovalReceiptLabel(receipt)}</p>
      ))}
    </details>
  );
}
