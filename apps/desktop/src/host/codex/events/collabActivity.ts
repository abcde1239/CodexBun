import type { CollabActivityEvent } from "@shared/conversation/conversation.ts";

// rust-v0.172.0 CollabAgentTool. Keep renderer labels bound to known tool names.
function isCollabTool(tool: unknown): tool is CollabActivityEvent["tool"] {
  switch (tool) {
    case "spawnAgent":
    case "sendInput":
    case "resumeAgent":
    case "wait":
    case "closeAgent":
    case "sendMessage":
    case "followupTask":
    case "interruptAgent":
    case "listAgents":
      return true;
    default:
      return false;
  }
}

// Both notification stages and stored turns carry the same flat ThreadItem.
export function readCollabActivityEvent(
  item: Record<string, unknown>,
  threadId: string,
  turnId: string,
  liveStage?: CollabActivityEvent["stage"],
): CollabActivityEvent | undefined {
  if (item.type !== "collabAgentToolCall" || item.senderThreadId !== threadId) return;
  const { id, tool, status } = item;
  if (typeof id !== "string" || !id.trim() || !isCollabTool(tool)) return;

  const stage = liveStage ?? (status === "inProgress" ? "started" : "completed");
  const failed = status === "failed" || status === "interrupted";
  // Successful non-wait operations are intentionally not transcript rows. A failed
  // operation can arrive without a start and need not have any known receivers.
  if (tool !== "wait" && (stage !== "completed" || !failed)) return;

  let displayStatus: CollabActivityEvent["status"] = "unknown";
  if (stage === "started" && status === "inProgress") displayStatus = status;
  if (stage === "completed" && (status === "completed" || failed)) displayStatus = status;
  // Completed means the wait returned, not that an agent succeeded (or even finished).
  return {
    type: "collabActivity",
    threadId,
    turnId,
    itemId: id,
    stage,
    tool,
    status: displayStatus,
  };
}
