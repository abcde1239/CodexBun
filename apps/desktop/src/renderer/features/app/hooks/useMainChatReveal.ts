import { useEffect, useState } from "react";
import type { MainChatReveal } from "@renderer/features/home/components/ProjectWorkbench";
import type { useWindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import type { ChatBodyHit } from "@shared/conversation/chatBodySearch.ts";

export function useMainChatReveal(
  {
    workspace,
    navigation,
    navigationError,
    openBodySearchThread,
  }: Pick<
    ReturnType<typeof useWindowWorkspace>,
    "workspace" | "navigation" | "navigationError" | "openBodySearchThread"
  >,
  { blocked, closeUsage }: { blocked: boolean; closeUsage: () => void },
) {
  const workspacePath = workspace?.path;
  const selectedThread = navigation?.activeThreadId;
  const [mainChatReveal, setMainChatReveal] = useState<MainChatReveal>();
  const [bodySearchNotice, setBodySearchNotice] = useState<{
    path: string;
    threadId: string;
    message: string;
  }>();
  function revealChat(side?: MainChatReveal["side"]) {
    setMainChatReveal({ side, finish: () => setMainChatReveal(undefined) });
  }
  async function revealBodyHit(hit: ChatBodyHit) {
    if (blocked) return false;
    const path = await openBodySearchThread(hit.workspacePath, hit.threadId);
    if (!path) return false;
    closeUsage();
    setBodySearchNotice(undefined);
    const reveal: MainChatReveal = {
      target: { path, threadId: hit.threadId, turnId: hit.turnId },
      finish(found) {
        setMainChatReveal((current) => (current === reveal ? undefined : current));
        if (found === false)
          setBodySearchNotice({
            path,
            threadId: hit.threadId,
            message: "找不到原始回合。会话历史可能已更新。",
          });
      },
    };
    setMainChatReveal(reveal);
    return true;
  }
  useEffect(() => {
    if (!mainChatReveal?.target) return;
    const { path, threadId } = mainChatReveal.target;
    if (workspacePath !== path || (navigation && selectedThread !== threadId)) {
      mainChatReveal.finish();
      return;
    }
    if (navigationError) {
      mainChatReveal.finish(false);
    }
  }, [mainChatReveal, selectedThread, navigation, navigationError, workspacePath]);

  return { mainChatReveal, bodySearchNotice, revealChat, revealBodyHit };
}
