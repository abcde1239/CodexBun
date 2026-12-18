import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import {
  gitHubMergeOptions,
  prInstructions,
  useGitHubDraftPreference,
  useGitHubMergePreference,
} from "@renderer/features/settings/preferences/githubPullRequestPreferences";
import {
  gitHubBranchLimit,
  gitHubPullRequestBodyLimit,
  gitHubPullRequestTitleLimit,
  type GitHubPullRequestAction,
} from "@shared/git/githubPullRequests";
import type { GitHubDetail, RepositoryState } from "@shared/settings/programming";
import "./github-pull-request-actions.css";

type ActionControls = {
  disabled: boolean;
  run: (action: GitHubPullRequestAction) => Promise<void>;
};

export function CreateGitHubPullRequest({
  workspacePath,
  state,
  disabled,
  run,
}: ActionControls & { workspacePath: string; state: RepositoryState }) {
  const formId = useId();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState("");
  const [generating, setGenerating] = useState(false);
  const [notice, setNotice] = useState("");
  const pending = useRef<string | undefined>(undefined);
  const stop = useCallback(() => {
    const requestId = pending.current;
    if (!requestId) return;
    pending.current = undefined;
    void getDesktopRpc()
      .then((rpc) => rpc.request.cancelGitHubPullRequestGeneration({ workspacePath, requestId }))
      .catch(() => {});
  }, [workspacePath]);
  useEffect(() => stop, [stop]);
  function cancel() {
    if (!pending.current) return;
    stop();
    setGenerating(false);
    setNotice("已取消生成。");
  }
  const locked = disabled || generating;
  const draft = useGitHubDraftPreference();
  if (!state.branch || !state.head || state.remotes.length === 0) return null;

  async function generate() {
    if (locked || pending.current) return;
    const instructions = prInstructions.read();
    if (instructions === null) {
      setNotice("无法读取 PR 生成指令，请检查 Git 设置。");
      return;
    }
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    setGenerating(true);
    setNotice("正在根据分支差异生成标题和说明…");
    try {
      const rpc = await getDesktopRpc();
      if (pending.current !== requestId) return;
      const result = await rpc.request.generateGitHubPullRequest(
        {
          workspacePath,
          requestId,
          branch: state.branch,
          head: state.head,
          base: base.trim() || undefined,
          instructions,
        },
        { maxRequestTime: 120000 },
      );
      if (pending.current !== requestId) return;
      setBase(result.base);
      setTitle(result.title);
      setBody(result.body);
      setNotice(
        result.source === "local"
          ? "已填入本地提交摘要。本地摘要不应用自定义写作指令。可在「设置 → 配置 → 供应商」中选择 CodexBun 供应商。"
          : "已填入标题和说明，可编辑后确认创建。",
      );
    } catch (error) {
      if (pending.current === requestId)
        setNotice(error instanceof Error ? error.message : "生成失败，请重试。");
    } finally {
      if (pending.current === requestId) {
        pending.current = undefined;
        setGenerating(false);
      }
    }
  }
  return (
    <details
      className="github-pull-request"
      onToggle={(event) => {
        if (!event.currentTarget.open) cancel();
      }}
    >
      <summary id={formId}>创建 PR</summary>
      <form
        aria-labelledby={formId}
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          if (locked || !title.trim()) return;
          void run({
            kind: "create-pr",
            branch: state.branch,
            head: state.head,
            base: base.trim() || undefined,
            title: title.trim(),
            body,
            draft: draft.enabled,
          });
        }}
      >
        <p>源分支 {state.branch} 必须已推送到 GitHub 仓库。</p>
        <label>
          目标分支（留空使用仓库默认分支）
          <input
            name="base"
            value={base}
            disabled={locked}
            maxLength={gitHubBranchLimit}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(event) => setBase(event.currentTarget.value)}
          />
        </label>
        <button type="button" disabled={locked} onClick={() => void generate()}>
          生成 PR 标题和说明
        </button>
        {generating && (
          <button type="button" onClick={cancel}>
            取消生成
          </button>
        )}
        {notice && <p role="status">{notice}</p>}
        <label>
          PR 标题（必填）
          <input
            name="title"
            value={title}
            required
            disabled={locked}
            maxLength={gitHubPullRequestTitleLimit}
            onChange={(event) => setTitle(event.currentTarget.value)}
          />
        </label>
        <label>
          PR 说明
          <textarea
            name="body"
            value={body}
            disabled={locked}
            rows={3}
            maxLength={gitHubPullRequestBodyLimit}
            onChange={(event) => setBody(event.currentTarget.value)}
          />
        </label>
        <label className="github-draft-choice">
          <input
            name="draft"
            type="checkbox"
            checked={draft.enabled}
            disabled={disabled}
            onChange={(event) => draft.choose(event.currentTarget.checked)}
          />
          创建为草稿
        </label>
        {draft.saveError && <p role="status">无法保存草稿偏好。</p>}
        <button type="submit" disabled={locked}>
          确认创建 PR…
        </button>
      </form>
    </details>
  );
}

export function MergeGitHubPullRequest({
  detail,
  disabled,
  run,
}: ActionControls & { detail: GitHubDetail }) {
  const strategy = useGitHubMergePreference();
  if (detail.pullRequest?.state !== "OPEN") return null;
  if (detail.pullRequest.isDraft) return <p>草稿 PR 需标为准备就绪后才能合并。</p>;
  return (
    <div className="github-pull-request">
      <label>
        合并方式
        <select
          value={strategy.value}
          disabled={disabled}
          onChange={(event) => strategy.choose(event.currentTarget.value)}
        >
          {gitHubMergeOptions.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {strategy.saveError && <p role="status">无法保存合并方式偏好。</p>}
      <button
        type="button"
        disabled={disabled}
        onClick={() =>
          void run({
            kind: "merge-pr",
            number: detail.number,
            url: detail.url,
            strategy: strategy.value,
          })
        }
      >
        确认合并 PR #{detail.number}…
      </button>
    </div>
  );
}
