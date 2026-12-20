import { isCodexThreadId } from "../../../shared/conversation/codexThreadId.ts";
import type { WorkspaceRuntime } from "../lanes/runtime.ts";
import { isArchived } from "../threads/store/catalog.ts";
import { createExternalDelegations } from "./externalDelegations.ts";

/** Explicit host opt-in only. Do not expose the peer registry or its functions through RPC. */
export function bindExternalChildren(
  runtime: Pick<WorkspaceRuntime, "selectedProject" | "readOwnedRoute" | "historyOwner">,
  workspacePath: string,
  parentThreadId: string,
  lease: AbortSignal,
) {
  if (!isCodexThreadId(parentThreadId)) throw Error("Invalid delegation parent");
  const owner = runtime.selectedProject(workspacePath);
  return createExternalDelegations({
    parentThreadId,
    lifetime: AbortSignal.any([runtime.historyOwner.signal, lease]),
    assertCurrent() {
      if (runtime.selectedProject(workspacePath) !== owner) throw Error("Delegation owner changed");
      const { threadId, catalog } = runtime.readOwnedRoute(owner);
      if (threadId !== parentThreadId || (catalog && isArchived(catalog, parentThreadId)))
        throw Error("Delegation parent unavailable");
    },
  });
}
