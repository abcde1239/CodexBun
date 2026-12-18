import { cloneRepository } from "../../../tools/git/clone.ts";
import { transportTarget } from "../../../tools/git/actions.ts";
import type { createThreadStore } from "../../../workspace/threads/store/threadStore.ts";
import type { windowApprovals } from "../../../workspace/turns/windowApprovals.ts";
import type { DesktopRequests } from "./types.ts";

export function cloneRequests(
  owner: AbortSignal,
  pickFolder: () => Promise<string[]>,
  confirmDesktopAction: ReturnType<typeof windowApprovals>["confirmDesktopAction"],
  store: Pick<ReturnType<typeof createThreadStore>, "registerMobileProject">,
  catalogChanged: (workspacePath: string) => void,
) {
  let pendingClone: AbortController | undefined;
  return {
    async cloneRepository({ url, name }) {
      if (pendingClone) throw new Error("此窗口已有克隆操作，请等待或停止后重试。");
      const controller = new AbortController();
      pendingClone = controller;
      const signal = AbortSignal.any([controller.signal, owner]);
      try {
        const address = transportTarget(url);
        const [parent] = await pickFolder();
        if (!parent || signal.aborted) return null;
        if (
          !(await confirmDesktopAction(
            { title: "克隆远端仓库", message: `地址：${address}\n目标：${parent}\\${name}` },
            signal,
          ))
        )
          return null;
        signal.throwIfAborted();
        const result = await cloneRepository(parent, name, address, signal);
        signal.throwIfAborted();
        store.registerMobileProject(result.path);
        catalogChanged(result.path);
        return result;
      } finally {
        if (pendingClone === controller) pendingClone = undefined;
      }
    },
    cancelRepositoryClone() {
      pendingClone?.abort();
    },
  } satisfies Partial<DesktopRequests>;
}
