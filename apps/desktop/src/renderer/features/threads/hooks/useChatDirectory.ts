import { useEffect, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type { ChatDirectoryEntry } from "@shared/workspace/workspace";

export function useChatDirectory(open: boolean, searching: boolean, refreshKey?: string) {
  const [rows, setRows] = useState<ChatDirectoryEntry[]>([]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    async function read() {
      const rpc = await getDesktopRpc();
      const known = await rpc.request.listChatDirectory({ discover: false });
      if (!current) return;
      if (Array.isArray(known)) setRows(known);
      if (searching) {
        const refreshed = await rpc.request.listChatDirectory(
          { discover: true },
          { maxRequestTime: 60_000 },
        );
        if (current && Array.isArray(refreshed)) setRows(refreshed);
      }
    }
    void read().catch(() => {});
    return () => {
      current = false;
    };
  }, [open, searching, refreshKey]);
  return rows;
}
