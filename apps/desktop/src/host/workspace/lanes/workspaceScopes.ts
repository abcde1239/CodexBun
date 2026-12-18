import { projectHasRunningReview } from "../reviews/detachedReviews.ts";
import { projectHasOperation } from "../projects/projectTools.ts";
// Includes foreground and retained lanes across all windows in this host process.
export const liveWorkspaceScopes = new Set<
  () => {
    currentPath?: string;
    threadId?: string;
    activePath?: string;
    activeLocalThread?: string;
    currentLocalThread?: string;
    switchingLocal: boolean;
    routing: boolean;
    invalidateEditedHistory: (workspacePath: string) => void;
  }
>();
// Edits mutate durable history. Reserve the project across this process until
// the replacement and its connection have settled, including during window close.
export const editingProjects = new Set<string>();

export function localChatIdleForStorage(threadId: string) {
  for (const read of liveWorkspaceScopes) {
    const scope = read();
    if (
      scope.routing ||
      scope.switchingLocal ||
      scope.currentLocalThread === threadId ||
      scope.activeLocalThread === threadId
    )
      return false;
  }
  return true;
}

export function worktreeIdleForRecovery(path: string) {
  if (projectHasOperation(path) || projectHasRunningReview(path)) return false;
  for (const read of liveWorkspaceScopes) {
    const scope = read();
    if (
      scope.routing ||
      scope.switchingLocal ||
      scope.currentPath === path ||
      scope.activePath === path
    )
      return false;
  }
  return true;
}
