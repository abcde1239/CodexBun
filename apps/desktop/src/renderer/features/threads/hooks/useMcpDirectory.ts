import { useLayoutEffect, useRef, useState } from "react";
import { listMcpDirectory } from "@renderer/services/conversations/mcpDirectory";
import type { McpDirectoryEntry } from "@shared/resources/mcpDirectory";

export type McpDirectorySnapshot = { after?: string; rows?: McpDirectoryEntry[]; failed?: boolean };
export function useMcpDirectory(workspacePath: string, scope: string, visible: boolean) {
  const [snapshot, set] = useState<McpDirectorySnapshot>();
  const version = useRef(0);
  useLayoutEffect(() => {
    set(undefined);
    return () => {
      version.current++;
    };
  }, [scope, visible]);
  async function query(after?: string) {
    const id = ++version.current;
    set({ after });
    try {
      const rows = await listMcpDirectory(workspacePath);
      if (version.current === id) set({ after, rows });
    } catch {
      if (version.current === id) set({ after, failed: true });
    }
  }
  return { query, snapshot };
}
