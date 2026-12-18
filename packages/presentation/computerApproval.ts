import type {
  ComputerApprovalCapability,
  ComputerApprovalReceipt,
  ComputerApprovalRequest,
  ComputerApprovalScope,
} from "@codexbun/mobile-protocol/computerApproval";

import { presentationMessages } from "./messages.ts";

const messages = presentationMessages.computerApproval;
export const computerApprovalCapabilityLabel: Record<ComputerApprovalCapability, string> =
  messages.capabilities;

export function computerApprovalCapabilities(request: ComputerApprovalRequest) {
  return messages.capabilityList(
    request.capabilities.map((kind) => computerApprovalCapabilityLabel[kind]),
  );
}

export function computerApprovalButtonLabel(scope: ComputerApprovalScope) {
  if (scope === "chat") return messages.buttons.chat;
  if (scope === "session") return messages.buttons.session;
  if (scope === "once") return messages.buttons.once;
  return messages.buttons.task;
}

export function computerApprovalReceiptLabel(receipt: ComputerApprovalReceipt) {
  const scope =
    receipt.scope === "chat" || receipt.scope === "session" || receipt.scope === "task"
      ? messages.scopes[receipt.scope]
      : messages.scopes.once;
  const parts = [
    receipt.decision === "approved" ? messages.approved(scope) : messages.declined,
    messages.target(receipt.target),
    messages.capabilitySummary(
      receipt.capabilities.map((item) => computerApprovalCapabilityLabel[item]),
    ),
  ];
  if (receipt.recipient) parts.push(messages.recipient(receipt.recipient));
  return messages.receipt(parts);
}
