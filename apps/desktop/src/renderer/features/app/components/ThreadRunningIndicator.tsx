import { useIsThreadRunning } from "@renderer/features/threads/hooks/useThreadRunning";
import "./thread-running-indicator.css";

export function ThreadRunningIndicator({
  workspacePath,
  threadId,
}: {
  workspacePath: string;
  threadId: string;
}) {
  const running = useIsThreadRunning(workspacePath, threadId);
  return running ? (
    <span className="sidebar-thread-running-indicator" role="img" aria-label="会话运行中" />
  ) : null;
}
