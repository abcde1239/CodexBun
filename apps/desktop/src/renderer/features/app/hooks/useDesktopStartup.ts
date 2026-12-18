import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { createComposerModelCatalog } from "@renderer/features/composer/state/composerModelCatalog";
import { loadXterm } from "@renderer/features/terminal/components/loadXterm";
import type { WindowWorkspace } from "@renderer/features/workspaces/hooks/useWindowWorkspace";
import { listManagedResources } from "@renderer/services/composer/managedResources";
import { observeProvider } from "@renderer/services/composer/providerEvents";
import { preloadWorkspaceComposerResources } from "@renderer/services/composer/preloadWorkspaceComposerResources";
import { prepareProjectDirectory } from "@renderer/services/projectTools/files";
import { preloadSettings } from "@renderer/services/settingsReads";

// Delay each pending preload once, without replaying completed work on every restore.
function whenVisible(run: () => void) {
  const start = () => {
    if (document.hidden) {
      document.addEventListener("visibilitychange", start);
      return;
    }
    document.removeEventListener("visibilitychange", start);
    run();
  };
  return { start, cancel: () => document.removeEventListener("visibilitychange", start) };
}

type StartupWorkspace = Pick<
  WindowWorkspace,
  | "desktop"
  | "loading"
  | "projectsLoaded"
  | "projectsError"
  | "workspace"
  | "navigation"
  | "navigationError"
>;

export function useDesktopStartup(state: StartupWorkspace) {
  const [modelCatalog] = useState(createComposerModelCatalog);
  const [warming, setWarming] = useState(state.desktop);
  const modelStatus = useStore(modelCatalog, (snapshot) => snapshot.status);
  const startupModelIssue = useStore(modelCatalog, (snapshot) => snapshot.startupIssue);
  const modelsPending = modelStatus === "idle" || modelStatus === "loading";
  const [modelNoticeHandled, setModelNoticeHandled] = useState(false);
  const workspacePath = state.workspace?.path;
  useEffect(() => {
    if (state.desktop && !state.loading) void modelCatalog.preload(workspacePath);
  }, [modelCatalog, state.desktop, state.loading, workspacePath]);
  useEffect(
    () =>
      observeProvider(({ switched }) => {
        if (switched) {
          void modelCatalog.changeProvider(workspacePath);
        }
      }),
    [modelCatalog, workspacePath],
  );
  const pending = [];
  if (state.loading || (!state.projectsLoaded && !state.projectsError)) pending.push("项目");
  if (workspacePath && !state.navigation && !state.navigationError) pending.push("会话列表");
  if (modelsPending) pending.push("模型");
  const startupStatus = pending.join("、");
  useEffect(() => {
    if (warming && !startupStatus) setWarming(false);
  }, [warming, startupStatus]);
  // A slow engine must not hold the whole shell behind the splash. The local
  // project registry is enough to navigate; each pane still guards its own reads.
  const shellReady = !state.loading && (state.projectsLoaded || Boolean(state.projectsError));
  useEffect(() => {
    if (!warming || !shellReady) return;
    const timer = window.setTimeout(() => setWarming(false), 350);
    return () => window.clearTimeout(timer);
  }, [warming, shellReady]);
  const deferPreloads =
    warming ||
    modelsPending ||
    Boolean(workspacePath && !state.navigation && !state.navigationError);
  useEffect(() => {
    if (!state.desktop || deferPreloads) return;
    // These local snapshots are window-wide and independent of project navigation.
    let active = true;
    const { start: run, cancel } = whenVisible(() => {
      void preloadSettings();
      // Stagger the two management reads. Opening the gallery early joins these same requests.
      void listManagedResources("plugins")
        .catch(() => {})
        .then(() => {
          if (active) void listManagedResources("market").catch(() => {});
        });
    });
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(run, { timeout: 2000 });
      return () => {
        active = false;
        cancel();
        window.cancelIdleCallback(id);
      };
    }
    const timer = window.setTimeout(run, 100);
    return () => {
      active = false;
      cancel();
      window.clearTimeout(timer);
    };
  }, [state.desktop, deferPreloads]);
  const toolProject = state.workspace?.kind === "projectless" ? undefined : workspacePath;
  useEffect(() => {
    if (!state.desktop || deferPreloads || !workspacePath) return;
    let active = true;
    let discardRoot: (() => void) | undefined;
    async function prepare() {
      if (!active || !workspacePath) return;
      if (toolProject) {
        discardRoot = prepareProjectDirectory(toolProject);
        void loadXterm().catch(() => {});
      }
      await preloadWorkspaceComposerResources(workspacePath, () => active);
    }
    const ready = whenVisible(() => void prepare());
    const cancel =
      typeof window.requestIdleCallback === "function"
        ? window.cancelIdleCallback.bind(window)
        : window.clearTimeout.bind(window);
    const timer =
      typeof window.requestIdleCallback === "function"
        ? window.requestIdleCallback(ready.start, { timeout: 1000 })
        : window.setTimeout(ready.start, 0);
    return () => {
      active = false;
      ready.cancel();
      cancel(timer);
      discardRoot?.();
    };
  }, [state.desktop, deferPreloads, toolProject, workspacePath]);
  return {
    modelCatalog,
    modelStatus,
    startupModelIssue,
    modelNoticeHandled,
    setModelNoticeHandled,
    startupStatus,
    warming,
    setWarming,
  };
}
