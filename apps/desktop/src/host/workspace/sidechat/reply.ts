// Limits count UTF-16 code units, including separators and the truncation notice.
export const SIDE_CHAT_REPLY_LIMIT = 65_536;
const notice = "\n\n（侧聊回复过长，已截断。）";
const budget = SIDE_CHAT_REPLY_LIMIT - notice.length;
const maxItems = 64;

// Bound both partial text and metadata during streaming, not just the eventual RPC response.
export function collectReply() {
  const items = new Map<string | undefined, string>();
  let used = 0;
  let truncated = false;
  return {
    update(id: string | undefined, text: string, append: boolean) {
      if ((id && id.length > 256) || (!items.has(id) && items.size >= maxItems)) {
        truncated = true;
        return;
      }
      if (!items.has(id) && items.size) used += 2;
      const previous = items.get(id) ?? "";
      if (!append) used -= previous.length;
      const room = Math.max(0, budget - used);
      if (text.length > room) truncated = true;
      // Copy only the retained prefix: a sliced JS string can pin its entire oversized packet.
      const fragment =
        text.length <= room
          ? text
          : Buffer.from(text.slice(0, room), "utf16le")
              .toString("utf16le")
              .replace(/[\uD800-\uDBFF]$/u, "");
      items.set(id, append ? previous + fragment : fragment);
      used += fragment.length;
    },
    text() {
      const text = [...items.values()].filter(Boolean).join("\n\n");
      return truncated ? text.slice(0, budget).replace(/[\uD800-\uDBFF]$/u, "") + notice : text;
    },
  };
}
import type { ConversationEvent } from "@shared/conversation/conversation.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";

export function collectSideChatSummary() {
  const files = new Set<string>();
  const servers = new Set<string>();
  const children = new Set<string>();
  return {
    observe(event: ConversationEvent) {
      if (event.type === "commandCompleted" && event.status === "completed" && event.exitCode === 0)
        for (const label of event.fileSourceLabels ?? []) if (files.size < 24) files.add(label);
      if (
        event.type === "mcpToolCall" &&
        event.stage === "completed" &&
        event.status === "completed" &&
        event.server !== "MCP" &&
        servers.size < 24
      )
        servers.add(event.server);
      if (event.type === "childThreadsCreated")
        for (const id of event.childThreadIds)
          if (children.size < 24 && isCodexThreadId(id) && id !== event.threadId) children.add(id);
    },
    snapshot() {
      return { files: [...files], servers: [...servers], children: [...children] };
    },
  };
}
