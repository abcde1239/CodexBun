import { isCodexThreadId } from "@shared/conversation/codexThreadId";
import type { ChatState } from "../state/chatState";

export type ThreadSummarySources = {
  readonly imageCount: number;
  readonly mcpServers: readonly string[];
  readonly fileLabels: readonly string[];
};

// Pass the selected chat's reconciled turns, not drafts or raw protocol payloads.
// A successful tool call identifies a participating service, not a cited document.
export function projectThreadSummarySources(
  turns: Readonly<ChatState["turns"]>,
): ThreadSummarySources {
  let imageCount = 0;
  const servers = new Set<string>();
  const files = new Set<string>();
  const maxFiles = 24;
  for (const turn of turns) {
    // An optimistic submission may fail before an actual turn is established.
    if (!turn.threadId || !turn.turnId) continue;
    const count = turn.imageCount ?? 0;
    if (Number.isSafeInteger(count) && count > 0) imageCount += count;
    for (const item of turn.items) {
      if (item.kind !== "command" && item.kind !== "mcpToolCall") continue;
      if (!item.final || item.status !== "completed") continue;
      if (item.kind === "command" && item.exitCode === 0) {
        for (const label of item.fileSourceLabels ?? []) {
          if (files.size === maxFiles) break;
          files.add(label);
        }
      }
      if (item.kind !== "mcpToolCall") continue;
      // "MCP" is also the host's anonymized fallback; never claim it identifies a server.
      if (item.server !== "MCP") servers.add(item.server);
    }
  }
  return { imageCount, mcpServers: [...servers], fileLabels: [...files] };
}

// Rows are evidence of a spawn, not proof its history is still available.
export function projectThreadSummary(turns: Readonly<ChatState["turns"]>, threadId: string) {
  const selected = turns.filter((turn) => turn.threadId === threadId && turn.turnId);
  const childIds = new Set<string>();
  for (const turn of selected) {
    for (const id of turn.childThreadIds ?? []) {
      if (isCodexThreadId(id) && id.toLowerCase() !== threadId.toLowerCase())
        childIds.add(id.toLowerCase());
    }
  }
  return { sources: projectThreadSummarySources(selected), childIds: [...childIds] };
}
