import type { WorktreeCreationSteps } from "@shared/git/localChatWorktree.ts";
import type { EnvironmentConfig } from "@shared/settings/programming.ts";
import { prepareRepositoryAction } from "../../tools/git/actions.ts";
import { discoverRegisteredGitWorktreePaths, openRepo } from "../../tools/git/repository.ts";
import { runGit } from "../../tools/git/process.ts";
import { withWorktreeDirectories, worktreeParentIdentity } from "../../tools/git/worktreeParent.ts";
import { prepareEnvironmentAction } from "../projects/environmentAction.ts";
import type { ConfirmBoundedGitMutation } from "../turns/windowApprovals.ts";

export async function fetchBeforeCreation(
  source: string,
  branch: string,
  remote: string,
  assertOwner: () => void,
  confirm: ConfirmBoundedGitMutation,
  signal: AbortSignal,
) {
  const fetch = await prepareRepositoryAction(source, { kind: "fetch", branch, remote }, signal);
  assertOwner();
  if (!(await confirm(source, "创建工作树前获取远端分支", fetch.details, signal))) return false;
  assertOwner();
  const result = await fetch.execute(signal, () => {});
  signal.throwIfAborted();
  if (result.exitCode !== 0) throw new Error("获取远端分支失败，工作树尚未创建。");
  return true;
}

// The creation mutation only checks out bounded, ordinary files. Bind setup to
// its physical checkout and clean detached commit on both sides of consent.
async function checkoutIdentity(source: string, target: string, expectedHead?: string) {
  const [verified] = await discoverRegisteredGitWorktreePaths(source, [target]);
  if (verified !== target) throw new Error("无法验证工作树目录。");
  const repo = await openRepo(target);
  if (!repo) throw new Error("无法验证工作树提交。");
  const [head, status, files, identity] = await Promise.all([
    runGit(repo.file, [...repo.args, "rev-parse", "--verify", "HEAD"], 128),
    runGit(
      repo.file,
      [...repo.args, "status", "--porcelain=v1", "--branch", "--untracked-files=all", "--ignored"],
      1024,
    ),
    runGit(repo.file, [...repo.args, "ls-files", "-v", "-z"], 128 * 1024),
    worktreeParentIdentity(target, source, false),
  ]);
  const oid = head.bytes.toString("ascii").trim();
  if (
    head.truncated ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid) ||
    oid !== expectedHead ||
    files.truncated ||
    files.bytes
      .toString("utf8")
      .split("\0")
      .some((row) => row && !row.startsWith("H ")) ||
    status.truncated ||
    status.bytes.toString("utf8").trimEnd() !== "## HEAD (no branch)"
  )
    throw new Error("工作树提交或文件已变化。");
  return { oid, identity };
}

export async function initializeCreatedWorktree(
  source: string,
  target: string,
  expectedHead: string | undefined,
  selection: NonNullable<WorktreeCreationSteps["environmentAction"]>,
  read: (path: string) => Promise<EnvironmentConfig>,
  assertOwner: () => void,
  confirm: ConfirmBoundedGitMutation,
  signal: AbortSignal,
) {
  const before = await checkoutIdentity(source, target, expectedHead);
  const action = await prepareEnvironmentAction(read, source, target, selection);
  assertOwner();
  if (!(await confirm(target, action.title, action.details, signal))) return "已跳过环境初始化。";
  return withWorktreeDirectories(target, async () => {
    const after = await checkoutIdentity(source, target, before.oid);
    if (after.identity !== before.identity) throw new Error("工作树目录已变化。");
    await action.verify();
    assertOwner();
    const result = await action.execute(signal);
    if (result.exitCode !== 0 || signal.aborted) throw new Error("环境动作未成功完成。");
    return "环境初始化已完成。";
  });
}
