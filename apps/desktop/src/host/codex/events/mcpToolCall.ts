import type { McpToolCallEvent } from "@shared/conversation/conversation.ts";
import { displayJson } from "./toolDetails.ts";

function isDisplayIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 128 &&
    !/[^A-Za-z0-9_.-]/u.test(value)
  );
}

// ItemStarted/CompletedNotification.item and Turn.items use the same flat ThreadItem.
export function readMcpToolCallEvent(
  item: Record<string, unknown> | undefined,
  threadId: string,
  turnId: string,
  liveStage?: McpToolCallEvent["stage"],
): McpToolCallEvent | undefined {
  if (item?.type !== "mcpToolCall") return;
  const { id, server, tool, status } = item;
  if (typeof id !== "string" || !id.trim()) return;
  // Ignore legacy fragments with no lifecycle metadata. Unsafe labels alone never hide an outcome.
  if (server === undefined && tool === undefined && status === undefined) return;
  const resources: NonNullable<McpToolCallEvent["resources"]> = [];
  const add = (uri: unknown, name: unknown, app = false) => {
    if (
      typeof uri !== "string" ||
      !uri ||
      uri.length > 2048 ||
      /[\p{Cc}\p{Cf}]/u.test(uri) ||
      resources.some((resource) => resource.uri === uri) ||
      resources.length >= 16
    )
      return;
    resources.push({
      uri,
      name: typeof name === "string" ? name.slice(0, 160) : uri.slice(0, 160),
      ...(app ? { app: true as const } : {}),
    });
  };
  const ui = item.mcpAppUi as Record<string, unknown> | undefined;
  add(ui?.resourceUri ?? item.mcpAppResourceUri, "工具交互界面", true);
  const result = item.result as
    | { content?: Record<string, unknown>[]; isError?: boolean }
    | undefined;
  for (const content of Array.isArray(result?.content) ? result.content : []) {
    if (!content || typeof content !== "object") continue;
    if (content.type === "resource_link") add(content.uri, content.name);
    if (content.type === "resource" && content.resource && typeof content.resource === "object") {
      const resource = content.resource as Record<string, unknown>;
      add(resource.uri, resource.name);
    }
  }

  return {
    type: "mcpToolCall",
    threadId,
    turnId,
    itemId: id,
    stage: liveStage ?? (status === "inProgress" ? "started" : "completed"),
    server: isDisplayIdentifier(server) ? server : "MCP",
    tool: isDisplayIdentifier(tool) ? tool : "tool",
    ...(resources.length ? { resources } : {}),
    ...((item.arguments !== undefined || item.result !== undefined || item.error !== undefined) && {
      detail: {
        arguments: displayJson(item.arguments),
        result: displayJson(item.result),
        error: displayJson(item.error),
      },
    }),
    status:
      status === "inProgress" || status === "completed" || status === "failed" ? status : "unknown",
  };
}
