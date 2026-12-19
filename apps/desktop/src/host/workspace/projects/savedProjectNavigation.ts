import type { ModelDisplay } from "@shared/composer/composerModel.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import type { ChildThreadRoute, Workspace, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import type { openConversation } from "../../codex/client/conversation.ts";
import type { ArtifactReceipts } from "../../codex/turns/generatedArtifact.ts";
import { runningReview } from "../reviews/detachedReviews.ts";
import { readProjectCheckHistory } from "../checks/projectCheckHistory.ts";
import type { ProjectChecks } from "../checks/checkEvidence.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import { rejectArchivedRoute } from "../threads/threadCatalog.ts";

type Conversation = Awaited<ReturnType<typeof openConversation>>;
type HistoryOptions = {
  binary?: string;
  projectChecks?: ProjectChecks;
  artifactReceipts?: ArtifactReceipts;
  historyConnections?: import("../../codex/client/historyConnections.ts").HistoryConnections;
};
export type SavedProjectRequest = { workspacePath: string; threadId?: string | null };
export type StagedProjectHistory = {
  workspace: Workspace;
  id: string;
  turns: Conversation["history"];
  modelDisplay?: ModelDisplay;
  childRoute?: ChildThreadRoute;
};

export function resolveSavedProjectRoute(
  index: ThreadStore,
  { workspacePath, threadId }: SavedProjectRequest,
  assertProjectRoot: (path: string) => void,
  savedWorkspace: (path: string) => Workspace,
) {
  const catalog = index.projectThreads(workspacePath, { forNavigation: true });
  assertProjectRoot(workspacePath);
  if (threadId != null && (typeof threadId !== "string" || !threadId.trim()))
    throw new Error("Unknown thread for this saved project");
  const id = threadId === undefined ? catalog.activeThreadId : threadId;
  rejectArchivedRoute(catalog, id);
  const discovered = id !== null && !catalog.threads.some((t) => t.id === id);
  if (discovered && index.savedProjectSettings?.(workspacePath)?.codexLink?.shareThreads === false)
    throw new Error("此项目已关闭共享会话列表。");
  return {
    target: savedWorkspace(workspacePath),
    id,
    catalog,
    discovered,
    commit() {
      assertProjectRoot(workspacePath);
      index.commitRoute(workspacePath, catalog.activeThreadId, id, discovered);
    },
  };
}

export async function stageProjectHistory(
  workspace: Workspace,
  id: string,
  catalog: WorkspaceThreads,
  bound: boolean,
  signal: AbortSignal,
  options: HistoryOptions,
): Promise<StagedProjectHistory> {
  let modelDisplay: ModelDisplay | undefined;
  let childRoute: ChildThreadRoute | undefined;
  const turns = await readProjectCheckHistory(
    options.projectChecks,
    workspace.path,
    options.binary,
    signal,
    id,
    bound,
    catalog.threads.map((t) => t.id),
    options.artifactReceipts,
    (value) => {
      modelDisplay = value;
    },
    options.historyConnections,
    options.historyConnections ? { limit: 1 } : undefined,
    (value) => {
      childRoute = value;
    },
  );
  return { workspace, id, modelDisplay, turns, ...(childRoute && { childRoute }) };
}

// Stage the destination while keeping the current conversation usable. Persist
// and adopt the new route without yielding, then await the old owner's cleanup.
export async function switchSavedProject(
  route: ReturnType<typeof resolveSavedProjectRoute>,
  owner: AbortController,
  {
    options,
    verifyDiscoveredThread,
    launch,
    beforeCommit,
    commitAndActivate,
  }: {
    options: HistoryOptions;
    verifyDiscoveredThread: (path: string, id: string, signal: AbortSignal) => Promise<unknown>;
    launch: (target: Workspace, id: string, owner: AbortController) => Promise<Conversation>;
    beforeCommit?: () => Promise<void>;
    commitAndActivate: (
      candidate?: Conversation,
      history?: StagedProjectHistory,
    ) => { workspace: Workspace; cleanup: Promise<void> };
  },
) {
  const { target, id, discovered, catalog } = route;
  let candidate: Conversation | undefined;
  let history: StagedProjectHistory | undefined;
  try {
    owner.signal.throwIfAborted();
    if (id !== null && !runningReview(target.path, id)) {
      if (isCodexThreadId(id)) {
        const staged = await stageProjectHistory(
          target,
          id,
          catalog,
          !discovered,
          owner.signal,
          options,
        );
        if (!staged.turns.some((turn) => turn.liveReviewRequestId)) history = staged;
      } else {
        if (discovered) await verifyDiscoveredThread(target.path, id, owner.signal);
        candidate = await launch(target, id, owner);
        if (candidate.threadId !== id) throw new Error("Mismatched saved thread");
      }
    }
    owner.signal.throwIfAborted();
    if (beforeCommit) {
      await beforeCommit();
      owner.signal.throwIfAborted();
    }
    const { workspace, cleanup } = commitAndActivate(candidate, history);
    candidate = undefined;
    // The new route already owns the window. Cleanup failure must not tell
    // the renderer to keep showing the previous route.
    await cleanup.catch((error: unknown) => {
      console.warn("已切换项目，但未能清理此前会话的资源。", error);
    });
    return workspace;
  } finally {
    await candidate?.close();
  }
}
