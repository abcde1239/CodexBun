import { Notification } from "@renderer/features/app/components/Notification";
import { gitMessages as copy } from "../locale";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useId, useState } from "react";
import type {
  GitComparisonEndpoint,
  GitComparisonHistory,
  GitComparisonPatch,
  GitComparisonRefs,
  GitComparisonSelection,
  GitComparisonStats,
  GitComparisonTip,
} from "@shared/git/gitComparison";
import {
  getGitComparisonHistory,
  getGitComparisonPatch,
  getGitComparisonRefs,
  getGitComparisonStats,
} from "../../../services/projectTools/gitWorktree";
import { useGitDiffPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import { GitPatchPreview } from "./GitPatchPreview";
import "./git-history-comparison.css";

type Read<T> = { phase: "loading" | "error" } | { phase: "ready"; value: T };
const endpoint = (tip: GitComparisonTip): GitComparisonEndpoint => ({ tip, commitOid: tip.oid });
const refLabel = (tip: GitComparisonTip) =>
  tip.ref === "HEAD" ? copy.compareHead : tip.ref.slice("refs/heads/".length);

export function GitHistoryComparison(props: { id: string; workspacePath: string }) {
  return <ProjectHistoryComparison key={props.workspacePath} {...props} />;
}

function ProjectHistoryComparison({ id, workspacePath }: { id: string; workspacePath: string }) {
  const { enabled: ignoreWhitespace } = useGitDiffPreference();
  const [revision, setRevision] = useState(0);
  const [refs, setRefs] = useState<Read<GitComparisonRefs>>({ phase: "loading" });
  useEffect(() => {
    let current = true;
    void getGitComparisonRefs(workspacePath).then(
      (value) => {
        if (current) setRefs({ phase: "ready", value });
      },
      () => {
        if (current) setRefs({ phase: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [workspacePath, revision]);

  const tips =
    refs.phase === "ready"
      ? [...(refs.value.head ? [refs.value.head] : []), ...refs.value.refs]
      : [];
  return (
    <section id={id} aria-label={copy.compareRegion} className="git-history-comparison">
      <div className="git-history-heading">
        <h3>{copy.compareCommits}</h3>
        <button
          type="button"
          className="git-history-action"
          disabled={refs.phase === "loading"}
          onClick={() => {
            setRefs({ phase: "loading" });
            setRevision((value) => value + 1);
          }}
        >
          {copy.refreshRefs}
        </button>
      </div>
      {refs.phase === "loading" && (
        <LoadingSkeleton scene="resource-list" label={copy.loadingRefs} />
      )}
      {refs.phase === "error" && <Notification type="error">{copy.refsError}</Notification>}
      {refs.phase === "ready" && refs.value.truncated && <p role="status">{copy.refsTruncated}</p>}
      {refs.phase === "ready" && !tips.length && <p role="status">{copy.noComparable}</p>}
      {tips[0] && (
        <ComparisonChoices
          key={revision + ":" + ignoreWhitespace}
          ignoreWhitespace={ignoreWhitespace}
          workspacePath={workspacePath}
          tips={tips}
        />
      )}
    </section>
  );
}

function ComparisonChoices({
  workspacePath,
  tips,
  ignoreWhitespace,
}: {
  workspacePath: string;
  tips: GitComparisonTip[];
  ignoreWhitespace: boolean;
}) {
  const [base, setBase] = useState(() =>
    endpoint(tips.find((tip) => tip.oid !== tips[0].oid) ?? tips[0]),
  );
  const [head, setHead] = useState(() => endpoint(tips[0]));
  const [result, setResult] = useState<Read<GitComparisonStats> | null>(null);
  const selection = { base, head, ...(ignoreWhitespace && { ignoreWhitespaceChanges: true }) };
  const busy = result?.phase === "loading";

  async function compare() {
    if (busy) return;
    setResult({ phase: "loading" });
    try {
      const value = await getGitComparisonStats(workspacePath, selection);
      setResult({ phase: "ready", value });
    } catch {
      setResult({ phase: "error" });
    }
  }

  return (
    <>
      <div className="git-history-endpoints">
        <EndpointPicker
          label={copy.base}
          workspacePath={workspacePath}
          tips={tips}
          value={base}
          disabled={busy}
          onChange={(value) => {
            setBase(value);
            setResult(null);
          }}
        />
        <EndpointPicker
          label={copy.compareTarget}
          workspacePath={workspacePath}
          tips={tips}
          value={head}
          disabled={busy}
          onChange={(value) => {
            setHead(value);
            setResult(null);
          }}
        />
      </div>
      <div className="git-history-actions">
        <p className="git-history-note">{copy.compareHint}</p>
        <button
          type="button"
          className="git-history-action"
          disabled={busy}
          onClick={() => void compare()}
        >
          {copy.compareFiles}
        </button>
      </div>
      {busy && <p role="status">{copy.comparing}</p>}
      {result?.phase === "error" && <Notification type="error">{copy.compareError}</Notification>}
      {result?.phase === "ready" && (
        <>
          <p className="git-history-note">
            {copy.commitRange}
            <bdi>
              {refLabel(base.tip)} @ {base.commitOid.slice(0, 12)}
            </bdi>{" "}
            →{" "}
            <bdi>
              {refLabel(head.tip)} @ {head.commitOid.slice(0, 12)}
            </bdi>
          </p>
          {result.value.truncated && <p role="status">{copy.compareTruncated}</p>}
          {!result.value.files.length ? (
            <p role="status">{copy.compareEmpty}</p>
          ) : (
            <ComparisonFiles
              workspacePath={workspacePath}
              selection={selection}
              files={result.value.files}
            />
          )}
        </>
      )}
    </>
  );
}

function ComparisonFiles({
  workspacePath,
  selection,
  files,
}: {
  workspacePath: string;
  selection: GitComparisonSelection;
  files: GitComparisonStats["files"];
}) {
  const fileStatsId = useId();
  const [preview, setPreview] = useState<(Read<GitComparisonPatch> & { path: string }) | null>(
    null,
  );

  async function togglePatch(path: string) {
    if (preview?.path === path) {
      setPreview(null);
      return;
    }
    const pending = { path, phase: "loading" } as const;
    setPreview(pending);
    try {
      const value = await getGitComparisonPatch(workspacePath, selection, path);
      setPreview((current) => (current === pending ? { path, phase: "ready", value } : current));
    } catch {
      setPreview((current) => (current === pending ? { path, phase: "error" } : current));
    }
  }

  return (
    <ul className="git-history-files" role="list" aria-label={copy.fileStats}>
      {files.map(({ path, lines }, index) => {
        const open = preview?.path === path ? preview : null;
        const action = open ? copy.collapsePatch : copy.viewPatch;
        const statsId = `${fileStatsId}-${index}`;
        return (
          <li key={path}>
            <button
              type="button"
              className="git-history-file-toggle"
              aria-label={`${action}：${path}`}
              aria-describedby={statsId}
              aria-expanded={open !== null}
              onClick={() => void togglePatch(path)}
            >
              <span className="git-history-file-summary">
                <bdi className="git-history-path">{path}</bdi>
                <span id={statsId} className="git-history-file-stats">
                  {lines ? copy.lineStats(lines.added, lines.removed) : copy.noLineStats}
                </span>
              </span>
              <span className="git-history-file-action">{action}</span>
            </button>
            {open?.phase === "loading" && (
              <LoadingSkeleton scene="diff" label={copy.loadingPatch} />
            )}
            {open?.phase === "error" && <Notification type="error">{copy.patchError}</Notification>}
            {open?.phase === "ready" &&
              (open.value.truncated ? (
                <p role="status">{copy.patchTooLarge}</p>
              ) : !open.value.patch ? (
                <p role="status">{copy.noPatchAfterWhitespace}</p>
              ) : (
                <div
                  className="git-history-patch"
                  role="region"
                  aria-label={copy.commitPatch(path)}
                  tabIndex={0}
                >
                  <GitPatchPreview text={open.value.patch} truncated={open.value.truncated} />
                </div>
              ))}
          </li>
        );
      })}
    </ul>
  );
}

function EndpointPicker({
  label,
  workspacePath,
  tips,
  value,
  disabled,
  onChange,
}: {
  label: string;
  workspacePath: string;
  tips: GitComparisonTip[];
  value: GitComparisonEndpoint;
  disabled: boolean;
  onChange: (value: GitComparisonEndpoint) => void;
}) {
  return (
    <fieldset className="git-history-endpoint" disabled={disabled}>
      <legend>{label}</legend>
      {tips.length > 1 ? (
        <label>
          {copy.ref}
          <select
            value={value.tip.ref}
            onChange={(event) => {
              const tip = tips.find(({ ref }) => ref === event.currentTarget.value);
              if (tip) onChange(endpoint(tip));
            }}
          >
            {tips.map((tip) => (
              <option key={tip.ref} value={tip.ref}>
                {refLabel(tip)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="git-history-ref">
          <bdi>{refLabel(value.tip)}</bdi>
        </p>
      )}
      <CommitPicker
        key={`${value.tip.ref}:${value.tip.oid}`}
        workspacePath={workspacePath}
        value={value}
        onChange={onChange}
      />
    </fieldset>
  );
}

function CommitPicker({
  workspacePath,
  value,
  onChange,
}: {
  workspacePath: string;
  value: GitComparisonEndpoint;
  onChange: (value: GitComparisonEndpoint) => void;
}) {
  const [history, setHistory] = useState<Read<GitComparisonHistory> | null>(null);
  async function loadHistory() {
    if (history?.phase === "loading") return;
    setHistory({ phase: "loading" });

    try {
      const commits = await getGitComparisonHistory(workspacePath, value.tip);
      setHistory({ phase: "ready", value: commits });
    } catch {
      setHistory({ phase: "error" });
    }
  }

  return (
    <>
      <div className="git-history-commit-tools">
        <button
          type="button"
          className="git-history-action"
          disabled={history?.phase === "loading"}
          onClick={() => void loadHistory()}
        >
          {history?.phase === "ready" ? copy.reloadCommitHistory : copy.loadCommitHistory}
        </button>
        {history?.phase === "ready" && history.value.commits.length > 1 ? (
          <label>
            {copy.commit}
            <select
              value={value.commitOid}
              onChange={(event) =>
                onChange({
                  tip: value.tip,
                  commitOid: event.currentTarget.value,
                })
              }
            >
              {history.value.commits.map(({ oid, subject }) => (
                <option value={oid} key={oid}>
                  {oid.slice(0, 12)} · {subject || copy.noSubject}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="git-history-tip">
            {copy.selectedCommit}
            <bdi>{value.commitOid.slice(0, 12)}</bdi>
          </p>
        )}
      </div>
      {history?.phase === "loading" && (
        <LoadingSkeleton scene="resource-list" label={copy.loadingCommitHistory} />
      )}
      {history?.phase === "error" && (
        <Notification type="error">{copy.commitHistoryError}</Notification>
      )}
      {history?.phase === "ready" && history.value.truncated && (
        <p role="status">{copy.commitHistoryTruncated}</p>
      )}
    </>
  );
}
