import type { WorkspaceRuntime } from "../lanes/runtime.ts";
import type { DetachedReviewRequest } from "@shared/composer/composerModel.ts";
import { runningReview } from "./detachedReviews.ts";
import { projectHasOperation } from "../projects/projectTools.ts";
import { rejectArchivedRoute } from "../threads/threadCatalog.ts";
export function createReviewCommands({
  selectedProject,
  savedStore,
  options,
  reviews,
  assertReviewEnabled,
  state,
  ownedThreadId,
}: WorkspaceRuntime) {
  return {
    getProjectReviewSettings(this: void, { workspacePath }: { workspacePath: string }) {
      const owner = selectedProject(workspacePath);
      return savedStore().getProjectReviewSettings(owner.path);
    },

    setProjectReviewSetting(
      this: void,
      input: import("@shared/workspace/projectReview.ts").ReviewSettingChange,
    ) {
      selectedProject(input.workspacePath);
      return savedStore().setProjectReviewSetting(input);
    },

    async navigateReviewSymbol(
      this: void,
      input: import("@shared/workspace/projectReview.ts").ReviewSymbolRequest,
    ) {
      const owner = selectedProject(input.workspacePath);
      const epoch = options.desktopForegroundEpoch?.();
      function assertCurrent() {
        if (
          selectedProject(input.workspacePath) !== owner ||
          (options.desktopForegroundEpoch &&
            (epoch === undefined || epoch !== options.desktopForegroundEpoch()))
        )
          throw new Error("项目已切换，请重新选择符号。");
        if (!savedStore().getProjectReviewSettings(owner.path).navigationEnabled)
          throw new Error("此项目已关闭代码导航。");
      }
      assertCurrent();
      const { navigateReviewSymbol } = await import("../../tools/files/reviewNavigation.ts");
      const result = await navigateReviewSymbol(owner.path, input, assertCurrent);
      assertCurrent();
      return result;
    },

    startDetachedReview(input: DetachedReviewRequest) {
      const owner = selectedProject(input?.workspacePath);
      const index = savedStore();
      const epoch = options.desktopForegroundEpoch?.();
      return reviews.start(input, index, () => {
        assertReviewEnabled(owner.path);
        if (
          selectedProject(owner.path) !== owner ||
          (options.desktopForegroundEpoch &&
            (epoch === undefined || options.desktopForegroundEpoch() !== epoch)) ||
          !state.hydrated ||
          ownedThreadId(owner) !== input.originThreadId
        )
          throw new Error("原会话已切换，未启动独立审查。");
        const catalog = index.projectThreads(owner.path);
        rejectArchivedRoute(catalog, input.originThreadId);
        if (runningReview(owner.path, input.originThreadId) || projectHasOperation(owner.path))
          throw new Error("请等待当前项目操作结束后再开始独立审查。");
      });
    },
  };
}
