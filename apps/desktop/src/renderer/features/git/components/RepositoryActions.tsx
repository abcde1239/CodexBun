import { invalidateWorktree } from "@renderer/services/projectTools/worktreeChanges";
import { Notification } from "@renderer/features/app/components/Notification";
import { gitMessages as copy } from "../locale";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import {
  newBranchName,
  useBranchPrefix,
} from "@renderer/features/settings/preferences/gitBranchPrefix";
import { useGitLeasePushPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import { useCallback, useEffect, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import type {
  RepositoryState,
  RepositoryAction,
  Operation,
  GitHubEntry,
  GitHubDetail,
} from "@shared/settings/programming";
import { OperationView } from "@renderer/features/projectTools/components/OperationView";
import { CreateGitHubPullRequest, MergeGitHubPullRequest } from "./GitHubPullRequestActions";
import "./repository-actions.css";
export function RepositoryActions({
  workspacePath,
  visible = true,
}: {
  workspacePath: string;
  visible?: boolean;
}) {
  const [state, setState] = useState<RepositoryState>(),
    [readError, setReadError] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [branch, setBranch] = useState(""),
    [remote, setRemote] = useState(""),
    [operation, setOperation] = useState<Operation>(),
    [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void getDesktopRpc()
      .then((rpc) => rpc.request.getRepositoryState({ workspacePath }))
      .then(
        (value) => {
          if (live) {
            setState(value);
            setBranch(value.branch);
            setRemote(value.remotes[0]?.name ?? "");
            setReadError("");
          }
        },
        (e) => {
          if (live) setReadError(e.message);
        },
      );
    return () => {
      live = false;
    };
  }, [workspacePath, refresh, visible]);
  const settled = useCallback(
    (result: Operation) => {
      setOperation(result);
      setRefresh((r) => r + 1);
      invalidateWorktree(workspacePath);
    },
    [workspacePath],
  );
  async function run(action: RepositoryAction) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await (
        await getDesktopRpc()
      ).request.startRepositoryAction({ workspacePath, action }, { maxRequestTime: 90000 });
      if (result?.status === "running") setOperation(result);
      else if (result) settled(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : copy.operationFailed);
    } finally {
      setBusy(false);
    }
  }
  const prefix = useBranchPrefix();
  const lease = useGitLeasePushPreference();
  const createName = newBranchName(prefix, branch);
  const locked = busy || operation?.status === "running";
  return (
    <div className="repository-actions">
      <h4>{copy.branchAndRemote}</h4>
      {readError && <Notification type="error">{readError}</Notification>}
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
      <button
        type="button"
        disabled={locked}
        onClick={() => {
          setOperation(undefined);
          setError("");
          setRefresh((r) => r + 1);
        }}
      >
        {copy.refreshBranchRemote}
      </button>
      {state && (
        <>
          <p>{copy.currentBranchValue(state.branch || copy.detachedHead)}</p>
          <label>
            {copy.branch}
            <input
              list={`branches-${workspacePath.replace(/\W/g, "")}`}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
            <datalist id={`branches-${workspacePath.replace(/\W/g, "")}`}>
              {state.branches.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </label>
          <div>
            <button
              disabled={locked || !branch}
              onClick={() => void run({ kind: "checkout", branch })}
            >
              {copy.switchBranch}
            </button>
            <button
              disabled={locked || !branch || state.branches.includes(createName)}
              onClick={() => void run({ kind: "create-branch", branch: createName })}
            >
              {prefix && createName && createName !== branch
                ? copy.createAndSwitchTo(createName)
                : copy.createAndSwitch}
            </button>
          </div>
          <label>
            {copy.remote}
            <select value={remote} onChange={(e) => setRemote(e.target.value)}>
              <option value="">{copy.chooseRemote}</option>
              {state.remotes.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name} · {item.url}
                </option>
              ))}
            </select>
          </label>
          <div>
            {(
              [
                ["fetch", copy.fetch],
                ["pull", copy.pull],
                ["push", copy.push],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                disabled={locked || !remote || !branch}
                onClick={() => void run({ kind, remote, branch })}
              >
                {label}
              </button>
            ))}
            {lease.enabled && (
              <button
                disabled={locked || !remote || !branch || branch !== state.branch}
                onClick={() => void run({ kind: "push-with-lease", remote, branch })}
              >
                {copy.pushWithLease}
              </button>
            )}
          </div>
        </>
      )}
      {operation && (
        <OperationView
          key={operation.id}
          workspacePath={workspacePath}
          initial={operation}
          settled={settled}
        />
      )}
      <GitHubBrowser
        key={workspacePath}
        workspacePath={workspacePath}
        state={state}
        run={run}
        disabled={locked}
      />
    </div>
  );
}
function GitHubBrowser({
  workspacePath,
  state,
  run,
  disabled,
}: {
  workspacePath: string;
  state?: RepositoryState;
  run: (action: RepositoryAction) => Promise<void>;
  disabled: boolean;
}) {
  const [kind, setKind] = useState<"issue" | "pr">("pr"),
    [rows, setRows] = useState<GitHubEntry[]>(),
    [detail, setDetail] = useState<GitHubDetail>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load(number?: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const rpc = await getDesktopRpc();
      if (number)
        setDetail(
          await rpc.request.getGitHubDetail(
            { workspacePath, kind, number },
            { maxRequestTime: 120000 },
          ),
        );
      else {
        setDetail(undefined);
        setRows(
          await rpc.request.listGitHubEntries({ workspacePath, kind }, { maxRequestTime: 120000 }),
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : copy.loadGitHubFailed);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>GitHub</summary>
      <label>
        {copy.githubType}
        <select
          disabled={busy}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as "issue" | "pr");
            setRows(undefined);
            setDetail(undefined);
          }}
        >
          <option value="pr">{copy.pullRequests}</option>
          <option value="issue">{copy.issues}</option>
        </select>
      </label>
      <button disabled={busy} onClick={() => void load()}>
        {copy.loadGitHubList}
      </button>
      {kind === "pr" && state && (
        <CreateGitHubPullRequest
          key={JSON.stringify([state.branch, state.head, state.remotes])}
          workspacePath={workspacePath}
          state={state}
          run={run}
          disabled={busy || disabled}
        />
      )}
      {busy && <LoadingSkeleton scene="resource-list" label={copy.loadingGitHub} />}
      {error && <Notification type="error">{error}</Notification>}
      {rows && (
        <ul>
          {rows.map((entry) => (
            <li key={entry.number}>
              <button disabled={busy} onClick={() => void load(entry.number)}>
                #{entry.number} {entry.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {detail && (
        <article>
          <button
            type="button"
            disabled={busy || disabled}
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const result = await (
                  await getDesktopRpc()
                ).request.createGitHubChat(
                  {
                    workspacePath,
                    kind,
                    number: detail.number,
                    question: "请分析此条 GitHub 内容，指出问题并提出建议。",
                  },
                  { maxRequestTime: 120000 },
                );
                setError(copy.threadCreated(result.threadId));
              } catch (e) {
                setError(e instanceof Error ? e.message : copy.createThreadFailed);
              } finally {
                setBusy(false);
              }
            }}
          >
            {kind === "pr" ? copy.askPr : copy.askIssue}
          </button>
          <h4>
            #{detail.number} {detail.title}
          </h4>
          <p className="programming-text">{detail.body}</p>
          {detail.comments.map((comment, index) => (
            <blockquote key={index}>
              <strong>{comment.author}</strong>
              <p className="programming-text">{comment.body}</p>
            </blockquote>
          ))}
          {detail.diff !== undefined && (
            <details>
              <summary>{copy.prDiff}</summary>
              <pre tabIndex={0}>{detail.diff}</pre>
            </details>
          )}
          {kind === "pr" && (
            <>
              <button
                disabled={disabled || busy}
                onClick={() => void run({ kind: "checkout-pr", number: detail.number })}
              >
                {copy.checkoutPr}
              </button>
              <MergeGitHubPullRequest detail={detail} run={run} disabled={busy || disabled} />
            </>
          )}
          <button
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("codexbun:ask-context", {
                  detail: {
                    workspacePath,
                    text: `请分析 ${detail.url}\n标题：${detail.title}\n${detail.body}\n${detail.diff ?? ""}`,
                  },
                }),
              )
            }
          >
            {copy.askInChat}
          </button>
        </article>
      )}
    </details>
  );
}
