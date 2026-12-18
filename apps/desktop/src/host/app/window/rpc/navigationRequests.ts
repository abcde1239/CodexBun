import { historyOutputs } from "./historyOutputs.ts";
import { createHash } from "node:crypto";
import type { DesktopCatalogChanged } from "@shared/desktopRpc.ts";
import type { planProgressStore } from "../../../codex/turns/planProgressStore.ts";
import type { DesktopRequests, WindowWorkspace } from "./types.ts";

type NavigationOwner = Pick<
  WindowWorkspace,
  | "verifyHistoryOutput"
  | "getStagedRouteSnapshot"
  | "startLocalChat"
  | "openSavedProject"
  | "getThreadOccupancy"
  | "getSelectedRouteCatalog"
  | "getConversationSnapshot"
  | "activateWorkspaceThread"
  | "editWorkspaceThread"
  | "runThreadCommand"
  | "archiveProjectChats"
>;

export function navigationRequests(
  workspace: NavigationOwner,
  plans: Pick<ReturnType<typeof planProgressStore>, "restore">,
  catalogChanged: (path: string, scope?: DesktopCatalogChanged["scope"]) => void,
) {
  const outputs = historyOutputs();
  function project(
    workspacePath: string,
    turns: Parameters<typeof plans.restore>[1],
    earlier = false,
  ) {
    const restored = plans.restore(workspacePath, turns);
    return earlier || restored[0]?.historyBefore
      ? outputs.project(workspacePath, restored)
      : restored;
  }
  async function readRouteHistory(workspacePath: string, threadId: string | null) {
    outputs.select(workspacePath, threadId);
    if (!threadId) return;
    const snapshot = await workspace.getStagedRouteSnapshot(workspacePath).catch(() => undefined);
    if (snapshot?.threadId !== threadId) return;
    const history = { ...snapshot, turns: project(workspacePath, snapshot.turns) };
    return {
      ...history,
      revision: createHash("sha256").update(JSON.stringify(history)).digest("hex"),
    };
  }
  return {
    async startLocalChat(params) {
      // Opening a saved scratch or retained lane verifies the exact ID before returning.
      const selected = await workspace.startLocalChat(params);
      outputs.reset();
      return { ...selected, selectedLocalThreadId: params?.threadId ?? null };
    },
    async openSavedProject(params) {
      const selected = await workspace.openSavedProject(params);
      const navigation = workspace.getSelectedRouteCatalog(selected.path);
      if (!navigation) {
        outputs.select(selected.path, params.threadId ?? null);
        return selected;
      }
      const routeHistory = await readRouteHistory(selected.path, navigation.activeThreadId);
      return { ...selected, navigation: { ...navigation, routeHistory: routeHistory ?? null } };
    },
    async getHistoryOutput({ workspacePath, threadId, ticket }) {
      outputs.lookup(workspacePath, threadId, ticket);
      await workspace.verifyHistoryOutput(workspacePath, threadId);
      return outputs.lookup(workspacePath, threadId, ticket);
    },
    getThreadOccupancy: workspace.getThreadOccupancy,
    async getConversationHistory(params) {
      const response = await workspace.getConversationSnapshot(params);
      if (!params.earlier) {
        const thread = Array.isArray(response) ? response[0]?.threadId : response.threadId;
        outputs.select(params.workspacePath, thread ?? null);
      }
      return Array.isArray(response)
        ? project(params.workspacePath, response, !!params.earlier)
        : { ...response, turns: project(params.workspacePath, response.turns) };
    },
    async activateWorkspaceThread(params) {
      const navigation = await workspace.activateWorkspaceThread(params);
      const routeHistory = await readRouteHistory(params.workspacePath, navigation.activeThreadId);
      return { ...navigation, routeHistory: routeHistory ?? null };
    },
    editWorkspaceThread(params) {
      const result = workspace.editWorkspaceThread(params);
      catalogChanged(params.workspacePath, "threads");
      return result;
    },
    async runThreadCommand(params) {
      const result = await workspace.runThreadCommand(params);
      catalogChanged(params.workspacePath, "threads");
      return result;
    },
    async archiveProjectChats(params) {
      const result = await workspace.archiveProjectChats(params);
      catalogChanged(params.workspacePath, "threads");
      return result;
    },
  } satisfies Partial<DesktopRequests>;
}
