import type { WorkspaceRuntime } from "./runtime.ts";
import type { createMainChatExecution } from "../turns/mainChatExecution.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { mergeThreads, rejectArchivedRoute } from "../threads/threadCatalog.ts";
export function createLaneRouting(
  {
    state,
    computerTasks,
    computerSessionGrants,
    ownsSubmission,
    navigationBusy,
    store,
    assertProjectRoot,
    trackWorkspaceChange,
    savedWorkspace,
    requestIds,
    requireLiveScratch,
    engineCwd,
    releaseForegroundToolConsent,
    tools,
    discovery,
    scopedStore,
    threadCatalog,
    applyProjectSettings,
    ownedThreadId,
    readLoadedExecution,
  }: WorkspaceRuntime,
  { start }: ReturnType<typeof createMainChatExecution>,
) {
  return {
    // Internal to the window router. Neither this state nor its lifecycle hooks are RPCs.
    concurrency: {
      readLoadedExecution,
      state() {
        const submission = state.active;
        const conversation = submission?.conversation;
        const owner =
          computerTasks.approvalOwner(submission) ??
          (submission &&
          conversation &&
          conversation === state.session &&
          ownsSubmission(submission)
            ? {
                workspacePath: submission.workspace.path,
                projectless: submission.workspace.kind === "projectless",
                requestId: submission.requestId,
                threadId: conversation.threadId,
                turnId: submission.turnId,
                detachable: !state.controller?.signal.aborted && !submission.terminal,
              }
            : undefined);
        return {
          locked: Boolean(state.windowClosed || state.changing || state.closing || state.loading),
          busy: state.active !== undefined,
          owner,
        };
      },
      prepareMobileThread(path: string, threadId: string) {
        if (state.current || navigationBusy() || !store || !isCodexThreadId(threadId))
          throw new Error("移动会话通道不可用。");
        assertProjectRoot(path);
        const catalog = store.projectThreads(path);
        if (catalog.activeThreadId !== threadId) throw new Error("移动会话已变更。");
        rejectArchivedRoute(catalog, threadId);
        state.current = trackWorkspaceChange(savedWorkspace(path));
        state.viewedThread = { workspace: state.current, id: threadId };
        // run() verifies unbound threads through discovery and verifies the resume receipt.
        state.hydrated = true;
      },
      startBackgroundChat(
        path: string,
        requestId: string,
        prompt: string,
        beforeDispatch: () => void,
      ) {
        if (state.current || navigationBusy() || !store) throw new Error("后台聊天通道不可用。");
        assertProjectRoot(path);
        store.projectThreads(path, { forNavigation: true });
        state.current = trackWorkspaceChange(savedWorkspace(path));
        state.hydrated = true;
        return requestIds.issue(requestId, () =>
          start({ text: prompt, requestId, origin: "desktop-child", beforeDispatch }),
        );
      },
      watchComputerSessionGrant(path: string, threadId: string, onLost: () => void) {
        const session = state.session;
        if (state.current?.path !== path || session?.threadId !== threadId) return;
        const lifetime = session.computerRecipientLifetime?.();
        if (!lifetime || !computerSessionGrants.hasForRoute(lifetime, path, threadId)) return;
        // Retention depends on the exact main conversation connection, not a matching
        // project and thread on a different connection. This does not authorize a turn.
        return computerSessionGrants.subscribe(() => {
          if (!computerSessionGrants.hasForRoute(lifetime, path, threadId)) onLost();
        });
      },
      onIdle(listener: () => void) {
        state.onSubmissionIdle = listener;
      },
      localThreadId() {
        if (state.current?.kind !== "projectless" || !state.scratch) return;
        requireLiveScratch(state.current);
        engineCwd(state.current);
        return state.scratch.threadId;
      },
      detachForegroundTools() {
        releaseForegroundToolConsent();
        void tools.invalidateTerminal().catch(() => {});
        state.childStatusRead?.abort();
        tools.invalidatePreviews();
        void discovery.releaseCatalog();
        void discovery.releaseAutoReviewDiagnostic();
      },
      describeThreads(workspacePath: string) {
        return mergeThreads(
          scopedStore(workspacePath).projectThreads(workspacePath),
          threadCatalog.cachedRows(workspacePath),
        );
      },
      verifyRegisteredGitWorktree: tools.verifyRegisteredGitWorktree,
      refreshSelectedProjectSettings() {
        if (state.current && state.current.kind !== "projectless")
          applyProjectSettings(state.current, savedWorkspace(state.current.path));
      },
    },

    mobileSelection() {
      if (
        !state.current ||
        state.current.kind === "projectless" ||
        state.changing ||
        state.closing ||
        state.windowClosed ||
        !state.hydrated
      )
        throw new Error("No displayed project conversation");
      const id =
        state.session?.threadId ??
        (state.viewedThread?.workspace === state.current ? state.viewedThread.id : undefined);
      if (!id || id !== ownedThreadId(state.current))
        throw new Error("Desktop conversation changed");
      return { path: state.current.path, name: state.current.name, id };
    },
  };
}
