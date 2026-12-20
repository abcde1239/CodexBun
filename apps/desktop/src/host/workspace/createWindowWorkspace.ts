import { bindExternalChildren } from "./resources/bindExternalChildren.ts";
import { createWorkspaceRuntime } from "./lanes/runtime.ts";
import { createMainChatExecution } from "./turns/mainChatExecution.ts";
import { createTurnCommands } from "./turns/turnCommands.ts";
import { createWorkspaceNavigation } from "./lanes/workspaceNavigation.ts";
import { createResourceCommands } from "./resources/resourceCommands.ts";
import { createReviewCommands } from "./reviews/reviewCommands.ts";
import { createLaneRouting } from "./lanes/laneRouting.ts";
export { localChatIdleForStorage, worktreeIdleForRecovery } from "./lanes/workspaceScopes.ts";

export function createWindowWorkspace(...args: Parameters<typeof createWorkspaceRuntime>) {
  const runtime = createWorkspaceRuntime(...args);
  const turns = createMainChatExecution(runtime);
  return {
    bindExternalChildren: (path: string, parent: string, signal: AbortSignal) =>
      bindExternalChildren(runtime, path, parent, signal),
    ...createTurnCommands(runtime, turns),
    ...createWorkspaceNavigation(runtime),
    ...createResourceCommands(runtime),
    ...createReviewCommands(runtime),
    ...createLaneRouting(runtime, turns),
    ...runtime.tools.handlers,
    pickProjectSourceDirectory: runtime.sources.pickProjectSourceDirectory,
    updateProjectSourceDirectories: runtime.sources.updateProjectSourceDirectories,
    ...runtime.chatDirectory,
    close: runtime.close,
  };
}
