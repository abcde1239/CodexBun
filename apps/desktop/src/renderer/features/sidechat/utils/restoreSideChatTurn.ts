import type { RestoredTurn } from "@shared/conversation/conversation";
import { mergeComputerApprovalReceipts } from "@renderer/features/threads/utils/computerApprovalReceipts";
import type { SideChatTurn } from "../hooks/useSideChatProgress";

export function restoreSideChatTurn(row: RestoredTurn, id: number): SideChatTurn {
  const messages = new Map<string | undefined, string>();
  const artifacts = new Map<string, NonNullable<SideChatTurn["generatedArtifacts"]>[number]>();
  let receipts: SideChatTurn["computerApprovalReceipts"];
  for (const event of row.events) {
    if (event.threadId !== row.threadId || !("turnId" in event) || event.turnId !== row.turnId)
      continue;
    if (event.type === "message") messages.set(event.itemId, event.text);
    else if (event.type === "delta")
      messages.set(event.itemId, (messages.get(event.itemId) ?? "") + event.text);
    else if (event.type === "generatedArtifact") artifacts.set(event.itemId, event);
    else if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt)
      receipts = mergeComputerApprovalReceipts(receipts, [event]);
  }
  const started = row.startedAtMs;
  return {
    id,
    restoredStatus: row.status,
    sourceTurnId: row.turnId,
    prompt: row.prompt,
    reply: [...messages.values()].filter(Boolean).join("\n\n"),
    started:
      started !== undefined && Number.isFinite(new Date(started).getTime()) ? started : undefined,
    elapsed: row.durationMs,
    imageAttachments: row.imageAttachments,
    fileAttachments: row.fileAttachments,
    answeredQuestions: row.answeredQuestions,
    generatedArtifacts: [...artifacts.values()],
    computerApprovalReceipts: receipts,
  };
}
