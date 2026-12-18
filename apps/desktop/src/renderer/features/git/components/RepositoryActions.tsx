import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import {
  newBranchName,
  useBranchPrefix,
} from "@renderer/features/settings/preferences/gitBranchPrefix";
import { useGitLeasePushPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import { useEffect, useState } from "react";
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
  async function run(action: RepositoryAction) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await (
        await getDesktopRpc()
      ).request.startRepositoryAction({ workspacePath, action }, { maxRequestTime: 90000 });
      if (result) setOperation(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败。");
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
      <h4>分支与远端</h4>
      {readError && <p role="alert">{readError}</p>}
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        disabled={locked}
        onClick={() => {
          setOperation(undefined);
          setError("");
          setRefresh((r) => r + 1);
        }}
      >
        刷新分支与远端
      </button>
      {state && (
        <>
          <p>当前分支：{state.branch || "分离 HEAD"}</p>
          <label>
            分支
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
              切换分支
            </button>
            <button
              disabled={locked || !branch || state.branches.includes(createName)}
              onClick={() => void run({ kind: "create-branch", branch: createName })}
            >
              {prefix && createName && createName !== branch
                ? "创建并切换到 " + createName
                : "创建并切换"}
            </button>
          </div>
          <label>
            远端
            <select value={remote} onChange={(e) => setRemote(e.target.value)}>
              <option value="">选择远端</option>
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
                ["fetch", "获取"],
                ["pull", "拉取（仅快进）"],
                ["push", "推送"],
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
                租约推送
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
          settled={(result) => {
            setOperation(result);
            setRefresh((r) => r + 1);
          }}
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
      setError(e instanceof Error ? e.message : "GitHub 读取失败。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>GitHub</summary>
      <label>
        类型
        <select
          disabled={busy}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as "issue" | "pr");
            setRows(undefined);
            setDetail(undefined);
          }}
        >
          <option value="pr">Pull Requests</option>
          <option value="issue">Issues</option>
        </select>
      </label>
      <button disabled={busy} onClick={() => void load()}>
        读取列表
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
      {busy && <LoadingSkeleton scene="resource-list" label="正在读取 GitHub" />}
      {error && <p role="alert">{error}</p>}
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
                setError(`已创建独立只读会话：${result.threadId}，可从侧栏打开。`);
              } catch (e) {
                setError(e instanceof Error ? e.message : "无法创建会话。");
              } finally {
                setBusy(false);
              }
            }}
          >
            Ask {kind === "pr" ? "PR" : "Issue"} · 新会话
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
              <summary>PR 差异</summary>
              <pre tabIndex={0}>{detail.diff}</pre>
            </details>
          )}
          {kind === "pr" && (
            <>
              <button
                disabled={disabled || busy}
                onClick={() => void run({ kind: "checkout-pr", number: detail.number })}
              >
                检出 PR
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
            在聊天中提问
          </button>
        </article>
      )}
    </details>
  );
}
