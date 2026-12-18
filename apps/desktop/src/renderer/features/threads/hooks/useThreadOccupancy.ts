import { useEffect, useRef, useState, type Dispatch } from "react";
import { isCodexThreadId } from "@shared/conversation/codexThreadId";
import { getDesktopRpc, isDesktop } from "@renderer/services/platform/electrobun";
import type { ChatAction } from "../state/chatState";

export function useThreadOccupancy(
  workspacePath: string,
  threadId: string | null | undefined,
  enabled: boolean,
  dispatch: Dispatch<ChatAction>,
) {
  const [occupied, setOccupied] = useState<string>();
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!isDesktop || !enabled || !isCodexThreadId(threadId)) return;
    const id = threadId;
    let disposed = false,
      reading = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function probe() {
      if (disposed || reading || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      try {
        const rpc = await getDesktopRpc();
        if (disposed) return;
        const busy = await rpc.request.getThreadOccupancy({ workspacePath, threadId: id });
        if (disposed || typeof busy !== "boolean") return;
        if (busy && previous.current !== id) {
          previous.current = id;
          setOccupied(id);
        } else if (!busy && previous.current === id) {
          previous.current = undefined;
          dispatch({ type: "invalidateRouteHistory" });
          setOccupied(undefined);
        }
      } catch {
        // A transient bridge failure must not dismiss a confirmed writer.
      } finally {
        reading = false;
        if (!disposed) timer = setTimeout(probe, 1500);
      }
    }
    void probe();
    window.addEventListener("focus", probe);
    document.addEventListener("visibilitychange", probe);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener("focus", probe);
      document.removeEventListener("visibilitychange", probe);
    };
  }, [workspacePath, threadId, enabled, dispatch]);
  return !!threadId && occupied === threadId;
}
