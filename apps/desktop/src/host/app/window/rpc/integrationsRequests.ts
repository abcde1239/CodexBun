import type { WindowWorkspace, DesktopRequests } from "./types.ts";

export function integrationsRequests(workspace: WindowWorkspace) {
  return {
    createGitHubChat: workspace.createGitHubChat,
    listGitHubEntries: workspace.listGitHubEntries,
    getGitHubDetail: workspace.getGitHubDetail,
    openMcpResource: workspace.openMcpResource,
    closeMcpResource: workspace.closeMcpResource,
    callMcpAppTool: workspace.callMcpAppTool,
    readMcpAppResource: workspace.readMcpAppResource,
    getProjectReviewSettings: workspace.getProjectReviewSettings,
    setProjectReviewSetting: workspace.setProjectReviewSetting,
    navigateReviewSymbol: workspace.navigateReviewSymbol,
    generateGitHubPullRequest: workspace.generateGitHubPullRequest,
    cancelGitHubPullRequestGeneration: workspace.cancelGitHubPullRequestGeneration,
    startDetachedReview: workspace.startDetachedReview,
  } satisfies Partial<DesktopRequests>;
}
