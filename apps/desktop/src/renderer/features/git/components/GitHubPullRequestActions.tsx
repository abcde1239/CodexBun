import { Notification } from "@renderer/features/app/components/Notification";
import { gitMessages as copy } from "../locale";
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
    setNotice(copy.prGenerationCancelled);
  }
  const locked = disabled || generating;
  const draft = useGitHubDraftPreference();
  if (!state.branch || !state.head || state.remotes.length === 0) return null;

  async function generate() {
    if (locked || pending.current) return;
    const instructions = prInstructions.read();
    if (instructions === null) {
      setNotice(copy.prInstructionsError);
      return;
    }
    const requestId = crypto.randomUUID();
    pending.current = requestId;
    setGenerating(true);
    setNotice(copy.generatingPr);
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
      setNotice(result.source === "local" ? copy.prLocalSummary : copy.prDraftFilled);
    } catch (error) {
      if (pending.current === requestId)
        setNotice(error instanceof Error ? error.message : copy.prGenerationFailed);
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
      <summary id={formId}>{copy.createPr}</summary>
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
        <p>{copy.prSourceBranch(state.branch)}</p>
        <label>
          {copy.prBase}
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
          {copy.generatePr}
        </button>
        {generating && (
          <button type="button" onClick={cancel}>
            {copy.cancelGeneration}
          </button>
        )}
        {notice && <p role="status">{notice}</p>}
        <label>
          {copy.prTitle}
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
          {copy.prDescription}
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
          {copy.createAsDraft}
        </label>
        {draft.saveError && <Notification type="error">{copy.prDraftPrefError}</Notification>}
        <button type="submit" disabled={locked}>
          {copy.confirmCreatePr}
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
  if (detail.pullRequest.isDraft) return <p>{copy.draftNotMergeable}</p>;
  return (
    <div className="github-pull-request">
      <label>
        {copy.mergeStrategy}
        <select
          value={strategy.value}
          disabled={disabled}
          onChange={(event) => strategy.choose(event.currentTarget.value)}
        >
          {gitHubMergeOptions.map(({ value }) => (
            <option key={value} value={value}>
              {copy.mergeStrategies[value]}
            </option>
          ))}
        </select>
      </label>
      {strategy.saveError && <Notification type="error">{copy.mergePreferenceError}</Notification>}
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
        {copy.confirmMergePr(detail.number)}
      </button>
    </div>
  );
}
