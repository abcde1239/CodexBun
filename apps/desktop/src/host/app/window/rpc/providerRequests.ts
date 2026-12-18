import { homedir } from "node:os";
import { readAccountQuota } from "../../../codex/runtime/accountQuota.ts";
import { createAccountLogin } from "../../../codex/runtime/accountLogin.ts";
import { checkProviderSource } from "../../../codex/client/appServer.ts";
import { readCcsFootprint } from "../../../codex/runtime/ccsFootprint.ts";
import type { createProviderStore } from "../../../codex/runtime/providerStore.ts";
import type { windowApprovals } from "../../../workspace/turns/windowApprovals.ts";
import type { DesktopRequests, WindowWorkspace } from "./types.ts";

type ProviderStore = ReturnType<typeof createProviderStore>;
type ProviderSettings = ReturnType<ProviderStore["settings"]>;

export function providerRequests(
  workspace: Pick<WindowWorkspace, "getWorkspace">,
  providers: ProviderStore,
  binary: string | undefined,
  signal: AbortSignal,
  confirmDesktopAction: ReturnType<typeof windowApprovals>["confirmDesktopAction"],
  notifyOtherViews: (settings: ProviderSettings, switched: boolean) => ProviderSettings,
  openBrowser: (url: string) => boolean,
) {
  const login = createAccountLogin(binary, signal, openBrowser);
  let quotaRead:
    | {
        project: ReturnType<typeof workspace.getWorkspace>;
        promise: ReturnType<typeof readAccountQuota>;
      }
    | undefined;
  return {
    async getAccountQuota({ workspacePath }) {
      const project = workspace.getWorkspace();
      if (project?.path !== workspacePath || providers.active())
        return { status: "unsupported" as const };
      if (quotaRead && quotaRead.project === project) return quotaRead.promise;
      const cwd = project?.kind === "projectless" ? homedir() : (project?.path ?? homedir());
      const promise = readAccountQuota(
        cwd,
        binary,
        signal,
        () => workspace.getWorkspace() === project && !providers.active(),
      );
      quotaRead = { project, promise };
      try {
        return await promise;
      } finally {
        if (quotaRead?.promise === promise) quotaRead = undefined;
      }
    },
    loginWithChatGpt({ workspacePath, attempt }) {
      const project = workspace.getWorkspace();
      const cwd = project?.kind === "projectless" ? homedir() : (project?.path ?? homedir());
      return login.start(
        attempt,
        cwd,
        () =>
          workspacePath === project?.path &&
          workspace.getWorkspace() === project &&
          !providers.active(),
      );
    },
    cancelChatGptLogin: ({ attempt }) => login.cancel(attempt),
    getProviderSettings: providers.settings,
    discoverProviderModels: providers.discover,
    updateProviderDefault: async (input) => {
      const next = await providers.updateDefault(input);
      return notifyOtherViews(next, next.activeId === input.id);
    },
    saveProviderProfile: async (input) => notifyOtherViews(await providers.save(input), false),
    async selectProvider({ id }) {
      if (id === null) {
        const next = providers.select(null);
        return notifyOtherViews(next, true);
      }
      const previous = providers.settings();
      const profile = previous.profiles.find((p) => p.id === id);
      if (!profile) throw new Error("找不到供应商档案。");
      const project = workspace.getWorkspace();
      const cwd = project?.kind === "projectless" ? homedir() : (project?.path ?? homedir());
      await checkProviderSource(cwd, binary, signal);
      const allowed = await confirmDesktopAction(
        {
          title: "启用私有供应商",
          message:
            "CodexBun 的新连接将使用以下模型和地址。\n" + profile.model + "\n" + profile.baseUrl,
        },
        signal,
      );
      if (!allowed) throw new Error("未启用供应商。");
      if (
        previous.activeId !== providers.settings().activeId ||
        workspace.getWorkspace()?.path !== project?.path
      )
        throw new Error("供应商或工作区已更改，请重新选择。");
      const next = providers.select(id);
      return notifyOtherViews(next, true);
    },
    getCcsFootprint: () => readCcsFootprint(),
  } satisfies Partial<DesktopRequests>;
}
