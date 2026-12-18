export const gitHubMergeStrategies = ["merge", "squash", "rebase"] as const;
export type GitHubMergeStrategy = (typeof gitHubMergeStrategies)[number];

export const gitHubPullRequestTitleLimit = 120;
export const gitHubPullRequestBodyLimit = 16000;
export const gitHubBranchLimit = 180;
export const gitHubPrInstructionsLimit = 2000;

export type GitHubPullRequestGeneration = {
  params: {
    workspacePath: string;
    requestId: string;
    branch: string;
    head: string;
    base?: string;
    instructions: string;
  };
  response: { base: string; title: string; body: string; source: "provider" | "local" };
};
export type CancelGitHubPullRequestGeneration = {
  params: Pick<GitHubPullRequestGeneration["params"], "workspacePath" | "requestId">;
  response: void;
};

export type GitHubPullRequestAction =
  | {
      kind: "create-pr";
      branch: string;
      head: string;
      base?: string;
      title: string;
      body: string;
      draft: boolean;
    }
  | { kind: "merge-pr"; number: number; url: string; strategy: GitHubMergeStrategy };
