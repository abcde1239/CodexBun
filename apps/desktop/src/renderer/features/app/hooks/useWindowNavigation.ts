import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";

type Route = { path: string; threadId: string | null };
type Visit = Route & { selectionVersion: number };
type History = { entries: Route[]; index: number; usage?: "open" | "forward" };
type Replay = { target: Route; index: number };

function sameRoute(a: Route | undefined, b: Route) {
  return a?.path === b.path && a.threadId === b.threadId;
}

export function canStartNewChat(
  workspace: Pick<WindowWorkspace, "busy" | "workspace" | "navigation" | "navigationError">,
) {
  return (
    !workspace.busy &&
    (!workspace.workspace || Boolean(workspace.navigation && !workspace.navigationError))
  );
}

export function prepareNewChat(
  workspace: Pick<WindowWorkspace, "workspace" | "onActivate" | "chooseForNewChat">,
) {
  if (!workspace.workspace) return workspace.chooseForNewChat();
  // The list can still show null after the host bound the first turn to a thread.
  return workspace.onActivate(null);
}

// Window-local trail of committed project/thread selections, separate from each
// project's thread catalog and from transient views such as settings.
// Blank local chats have no saved ID to replay. Saved local chats can be
// reopened by ID even when their next visit gets a different workspace token.
export function useWindowNavigation(state: WindowWorkspace) {
  const [history, setHistory] = useState<History>({ entries: [], index: -1 });
  const [replay, setReplay] = useState<Replay>();
  const replayRef = useRef<Replay>(undefined);
  const lastVisit = useRef<Visit>(undefined);
  const listOwner = useRef<{ path: string | undefined; list: WindowWorkspace["navigation"] }>({
    path: undefined,
    list: null,
  });
  const projectless = state.workspace?.kind === "projectless";
  const { navigation, selectionVersion, selecting, switching, loading, navigationError } = state;
  const workspacePath = state.workspace?.path;
  const path = projectless
    ? navigation?.activeThreadId
      ? "local-chat:"
      : undefined
    : workspacePath;

  useLayoutEffect(() => {
    // On a path change the workspace hook clears the previous project's list
    // in a layout effect; never pair an old list with the incoming path.
    if (listOwner.current.list !== navigation)
      listOwner.current = { path: workspacePath, list: navigation };
    const visit =
      path && navigation && listOwner.current.path === workspacePath
        ? { path, threadId: navigation.activeThreadId, selectionVersion }
        : undefined;
    if (loading || selecting || switching) return;

    if (replay && replayRef.current === replay) {
      if (
        (path === replay.target.path ||
          (projectless && !navigation && replay.target.path === "local-chat:")) &&
        !visit &&
        !navigationError
      )
        return;
      replayRef.current = undefined;
      setReplay(undefined);
      if (visit && sameRoute(visit, replay.target)) {
        setHistory((current) => ({ ...current, index: replay.index }));
      }
      if (visit) lastVisit.current = visit;
      return;
    }
    if (!visit) return;
    const previous = lastVisit.current;
    lastVisit.current = visit;
    if (sameRoute(previous, visit)) return;
    setHistory((current) => {
      const entry = { path: visit.path, threadId: visit.threadId };
      if (sameRoute(current.entries[current.index], entry)) return current;
      // First send binds the current empty route to its thread without adding a
      // breadcrumb or discarding forward history.
      if (
        previous?.path === visit.path &&
        previous.threadId === null &&
        visit.threadId !== null &&
        previous.selectionVersion === visit.selectionVersion &&
        sameRoute(current.entries[current.index], previous)
      ) {
        const entries = current.entries.slice();
        entries[current.index] = entry;
        return { ...current, entries };
      }
      const entries = [...current.entries.slice(0, current.index + 1), entry].slice(-100);
      return {
        entries,
        index: entries.length - 1,
        ...(current.usage === "open" && { usage: current.usage }),
      };
    });
  }, [
    path,
    workspacePath,
    projectless,
    navigation,
    selectionVersion,
    selecting,
    switching,
    loading,
    navigationError,
    replay,
  ]);

  const usageOpen = history.usage === "open";
  const usageForward = history.usage === "forward" && history.index === history.entries.length - 1;
  const canOpenUsage = !replay && !loading && !selecting && !switching;
  function openUsage() {
    if (!canOpenUsage || replayRef.current) return;
    setHistory((current) => ({
      entries: current.entries.slice(0, current.index + 1),
      index: current.index,
      usage: "open",
    }));
  }
  function closeUsage() {
    setHistory((current) =>
      current.usage === "open" ? { ...current, usage: "forward" } : current,
    );
  }
  const ready = !state.busy && !replay && Boolean(projectless || (path && navigation));
  function targetIndex(direction: -1 | 1) {
    // The scratch route has no entry. Back returns to the current saved entry,
    // not the one before it. Forward cannot reopen a disposed scratch route.
    if (projectless && !path) return direction === -1 ? history.index : -1;
    return history.index + direction;
  }
  function canGo(target: Route | undefined): target is Route {
    return Boolean(ready && target && (target.path === path || !state.projectNavigationLock));
  }

  function go(direction: -1 | 1) {
    if (usageOpen) {
      if (direction === -1) closeUsage();
      return;
    }
    if (direction === 1 && usageForward) {
      openUsage();
      return;
    }
    const index = targetIndex(direction);
    const target = history.entries[index];
    if (replayRef.current || !canGo(target)) return;
    const attempt = { target, index };
    replayRef.current = attempt;
    // The cross-project action has no Promise result in its public API. Commit
    // its existing selecting guard before any asynchronous result, then wait
    // for the actual workspace/list above instead of moving optimistically.
    flushSync(() => {
      setReplay(attempt);
      if (target.path === "local-chat:" && target.threadId)
        void state.openLocalThread?.(target.threadId);
      else if (path !== target.path) state.onOpenProject(target.path, target.threadId);
      else if (navigation?.activeThreadId !== target.threadId)
        void state.onActivate(target.threadId);
    });
  }

  return {
    replaying: Boolean(replay),
    canOpenUsage,
    openUsage,
    closeUsage,
    usageOpen,
    canGoBack: usageOpen || canGo(history.entries[targetIndex(-1)]),
    canGoForward:
      !usageOpen && (usageForward ? canOpenUsage : canGo(history.entries[targetIndex(1)])),
    goBack: () => go(-1),
    goForward: () => go(1),
  };
}
