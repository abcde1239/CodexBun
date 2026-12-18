import type { ReviewTarget } from "@shared/composer/composerModel.ts";

export function verifiedReviewTarget(value: ReviewTarget): ReviewTarget {
  switch (value?.type) {
    case "uncommittedChanges":
      return { type: value.type };
    case "baseBranch":
      if (typeof value.branch === "string" && /^[A-Za-z0-9_./-]{1,180}$/.test(value.branch))
        return { type: value.type, branch: value.branch };
      break;
    case "commit":
      if (typeof value.sha === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value.sha))
        return { type: value.type, sha: value.sha, title: null };
  }
  throw new Error("代码审查目标无效。");
}

export function reviewTitle(target: ReviewTarget) {
  if (target.type === "commit") return "代码审查 · " + target.sha.slice(0, 12);
  if (target.type === "baseBranch") return "代码审查 · " + target.branch;
  return "代码审查 · 未提交更改";
}
