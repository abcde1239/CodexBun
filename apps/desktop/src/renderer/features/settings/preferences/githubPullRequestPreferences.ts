import {
  gitHubMergeStrategies,
  gitHubPrInstructionsLimit,
  type GitHubMergeStrategy,
} from "@shared/git/githubPullRequests";
import { gitWritingInstructions } from "./gitWritingInstructions";
import { createLocalPreference } from "./localPreference";

const useDraft = createLocalPreference("codexBun.github.draftPullRequests", ["on", "off"], "on");
export const prInstructions = gitWritingInstructions(
  "codexBun.github.pullRequestInstructions",
  gitHubPrInstructionsLimit,
);
export const useGitHubMergePreference = createLocalPreference(
  "codexBun.github.mergeStrategy",
  gitHubMergeStrategies,
  "merge",
);

const labels: Record<GitHubMergeStrategy, string> = {
  merge: "合并提交",
  squash: "压缩合并",
  rebase: "变基合并",
};
export const gitHubMergeOptions = gitHubMergeStrategies.map((value) => ({
  value,
  label: labels[value],
}));

export function useGitHubDraftPreference() {
  const draft = useDraft();
  return {
    enabled: draft.value === "on",
    choose: (enabled: boolean) => draft.choose(enabled ? "on" : "off"),
    saveError: draft.saveError,
  };
}
