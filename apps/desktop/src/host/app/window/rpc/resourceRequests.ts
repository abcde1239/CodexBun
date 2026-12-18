import type { resourceManager } from "../../../workspace/resources/resourceManagement.ts";
import type { DesktopRequests, WindowWorkspace } from "./types.ts";

export function resourceRequests(
  workspace: Pick<WindowWorkspace, "getWorkspace">,
  resources: ReturnType<typeof resourceManager>,
  onChange: () => void,
) {
  return {
    async browseManagedPlugin(params) {
      const owner = workspace.getWorkspace();
      try {
        const result = await resources.browse(params);
        if (workspace.getWorkspace() !== owner) throw new Error();
        return result;
      } catch {
        throw new Error("无法打开所选插件资源，请刷新后重试。");
      }
    },
    async listManagedResources(params) {
      const checkScope = () => {
        if (
          params.group === "skills" &&
          params.workspacePath !== undefined &&
          params.workspacePath !== (workspace.getWorkspace()?.path ?? null)
        )
          throw new Error("项目已切换，请刷新技能列表。");
      };
      checkScope();
      const result = await resources.list(params);
      checkScope();
      return result;
    },
    async changeManagedResource(change) {
      try {
        await resources.change(change);
      } catch {
        // CLI and installer errors may contain private arguments or index credentials.
        throw new Error("更改资源失败，请刷新目录并检查网络或引擎策略。");
      } finally {
        onChange();
      }
    },
  } satisfies Partial<DesktopRequests>;
}
