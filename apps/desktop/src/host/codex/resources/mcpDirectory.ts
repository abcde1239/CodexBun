import type { McpDirectoryEntry } from "@shared/resources/mcpDirectory.ts";
import { openAppServer } from "../client/appServer.ts";

type Request = Awaited<ReturnType<typeof openAppServer>>["request"];
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const label = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_.-]{1,128}$/u.test(v);
export async function readMcpDirectory(request: Request, signal: AbortSignal, threadId?: string) {
  const entries: McpDirectoryEntry[] = [];
  const cursors = new Set<string>();
  let toolCount = 0;
  let cursor: string | undefined;
  for (;;) {
    signal.throwIfAborted();
    const page = await request(
      "mcpServerStatus/list",
      {
        limit: 50,
        detail: "toolsAndAuthOnly",
        ...(threadId ? { threadId } : {}),
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    signal.throwIfAborted();
    if (!Array.isArray(page?.data) || entries.length + page.data.length > 512)
      throw new Error("Invalid MCP inventory");
    for (const row of page.data) {
      if (!record(row) || !record(row.tools)) throw new Error("Invalid MCP inventory");
      const name = label(row.name) ? row.name : "MCP";
      const keys = Object.keys(row.tools);
      toolCount += keys.length;
      if (toolCount > 8192 || keys.length > 2048) throw new Error("MCP inventory too large");
      const prefix = `mcp__${name}__`;
      entries.push({
        name,
        unavailable:
          row.toolsError != null ||
          ["failed", "authenticationRequired", "cancelled"].includes(String(row.runtimeStatus)),
        tools: keys
          .map((key) => (key.startsWith(prefix) ? key.slice(prefix.length) : key))
          .map((key) => (label(key) ? key : "tool"))
          .sort(),
      });
    }
    if (page.nextCursor == null) return entries.sort((a, b) => a.name.localeCompare(b.name));
    if (
      typeof page.nextCursor !== "string" ||
      !page.nextCursor ||
      cursors.has(page.nextCursor) ||
      cursors.size >= 32
    )
      throw new Error("Invalid MCP cursor");
    cursor = page.nextCursor;
    cursors.add(cursor);
  }
}

export async function discoverMcpDirectory(
  workspace: string,
  binary: string | undefined,
  signal: AbortSignal,
) {
  const server = await openAppServer({
    workspace,
    binary,
    signal,
    purpose: "mcp-directory",
    onNotification() {},
    onDisconnect() {},
  });
  try {
    return await readMcpDirectory(server.request, signal);
  } finally {
    await server.close();
  }
}
