import { listComposerResources } from "./composerResources";

export async function preloadWorkspaceComposerResources(
  workspacePath: string,
  isCurrent: () => boolean,
) {
  // Skills and plugins back different picker entry points. Keep apps off the
  // initial idle batch and let foreground callers join the exact scoped read.
  await Promise.allSettled([
    listComposerResources(workspacePath, "plugins"),
    listComposerResources(workspacePath, "skills"),
  ]);
  if (isCurrent()) await listComposerResources(workspacePath, "apps").catch(() => {});
}
