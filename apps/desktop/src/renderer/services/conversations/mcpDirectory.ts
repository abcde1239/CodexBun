import type { McpDirectoryEntry } from "@shared/resources/mcpDirectory";
import { getDesktopRpc } from "../platform/electrobun";
export async function listMcpDirectory(workspacePath: string): Promise<McpDirectoryEntry[]> {
  return (await getDesktopRpc()).request.listMcpDirectory(
    { workspacePath },
    { maxRequestTime: 25000 },
  );
}
