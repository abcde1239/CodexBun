import { Notification } from "@renderer/features/app/components/Notification";
import { gitMessages as copy } from "../locale";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { RepositoryActions } from "./RepositoryActions";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { GitEntry, GitGroup } from "@shared/git/gitWorktree";
import type { GitBoundedMutation } from "@shared/git/gitBoundedMutation";
import { runBoundedGitMutation } from "@renderer/services/projectTools/gitWorktree";
import { useGitDiffPreference } from "@renderer/features/settings/preferences/gitDiffPreference";
import { GitPushGuide } from "./GitPushGuide";
import { GitMutationForms } from "./GitMutationForms";
import { GitHistoryComparison } from "./GitHistoryComparison";
import { GitPatchPreview } from "./GitPatchPreview";
import {
  RegisteredGitWorktreeNavigator,
  type OpenRegisteredWorktree,
} from "./RegisteredGitWorktreeNavigator";
import { useGitWorktree } from "../hooks/useGitWorktree";
import "./git-worktree.css";

import { useGitUnstage } from "../hooks/useGitUnstage";
import { GitUnstageAction } from "./GitUnstageAction";

const groups = {
  staged: copy.staged,
  unstaged: copy.unstaged,
  untracked: copy.untracked,
} as const satisfies Record<GitGroup, string>;
const groupOrder = ["staged", "unstaged", "untracked"] as const;
type Props = {
  workspacePath: string;
  onClose: () => void;
  embedded?: boolean;
  preloadFirstDiff?: boolean;
  visible?: boolean;
  onBranch?: (name: string | null) => void;
  projectNavigationBlocked?: boolean;
  onOpenTerminal?: () => void;
  onOpenRegisteredWorktree?: OpenRegisteredWorktree;
};

// CodexMonitor dd61b9a: GitDiffPanel, GitDiffPanelOverview and GitDiffViewer.
// Keep the overview and per-file preview together; unstage is scoped to the selected file.
export function GitWorktreePanel(props: Props) {
  return <WorkspacePanel key={props.workspacePath} {...props} />;
}
function WorkspacePanel({
  workspacePath,
  onClose,
  embedded,
  onBranch,
  preloadFirstDiff,
  visible,
  projectNavigationBlocked,
  onOpenRegisteredWorktree,
  onOpenTerminal,
}: Props) {
  const close = useRef<HTMLButtonElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const detailId = useId();
  const refreshButton = useRef<HTMLButtonElement>(null);
  const unstage = useGitUnstage(workspacePath, () => {
    refreshButton.current?.focus({ preventScroll: true });
    collapse();
    void refresh();
  });
  useEffect(() => {
    if (unstage.phase === "failed") refreshButton.current?.focus({ preventScroll: true });
  }, [unstage.phase]);
  const { enabled: ignoreWhitespace } = useGitDiffPreference();
  const writePending = useRef(false);
  const [mutation, setMutation] = useState<{
    phase: "busy" | "done" | "cancelled" | "error";
    text: string;
  }>();
  const writing = unstage.busy || mutation?.phase === "busy";
  const { status, detail, refresh, refreshing, stale, refreshError, select, collapse } =
    useGitWorktree(workspacePath, preloadFirstDiff, visible, writing);
  const byGroup = useMemo(() => {
    const groups: Record<GitGroup, GitEntry[]> = { staged: [], unstaged: [], untracked: [] };
    if (status.phase === "ready")
      for (const entry of status.value.entries) groups[entry.group].push(entry);
    return groups;
  }, [status]);
  const writesAvailable = status.phase === "ready" && status.value.boundedWrites;
  const busy = stale || writing;
  const pending = () => stale || unstage.isPending() || writePending.current;
  async function mutate(action: GitBoundedMutation) {
    if (pending()) return false;
    writePending.current = true;
    setMutation({ phase: "busy", text: copy.waitingForApproval });
    try {
      const result = await runBoundedGitMutation(workspacePath, action);
      if (result.outcome === "cancelled") {
        setMutation({
          phase: "cancelled",
          text: action.kind === "worktree" ? copy.worktreeCancelled : copy.operationCancelled,
        });
        return false;
      }
      let text: string;
      switch (result.outcome) {
        case "staged":
          text = copy.fileStaged;
          break;
        case "staged-tracked":
          text = copy.filesStaged(result.count);
          break;
        case "restored":
          text = copy.editsDiscarded;
          break;
        case "committed":
          text = copy.committed;
          break;
        case "worktree-created":
          text = copy.createdDetached(result.path, result.initialization ?? "");
          break;
      }
      setMutation({ phase: "done", text });
      refreshButton.current?.focus({ preventScroll: true });
      void refresh();
      return true;
    } catch (error) {
      setMutation({
        phase: "error",
        text:
          action.kind === "worktree" && error instanceof Error
            ? error.message
            : copy.operationUnconfirmed,
      });
      refreshButton.current?.focus({ preventScroll: true });
      return false;
    } finally {
      writePending.current = false;
    }
  }
  const comparisonId = useId();
  const [more, setMore] = useState(false);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  useEffect(() => {
    if (status.phase !== "loading")
      onBranch?.(
        status.phase === "ready" && status.value.isRepository ? status.value.branch : null,
      );
  }, [status, onBranch]);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      className="git-worktree-panel"
      aria-label={copy.worktree}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.stopPropagation();
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="git-worktree-heading">
        <h2>{copy.worktree}</h2>
        {status.phase === "ready" && status.value.isRepository && (
          <>
            <span className="git-worktree-branch" aria-label={copy.currentBranch}>
              <bdi>{status.value.branch ?? copy.noBranch}</bdi>
            </span>
            <button
              type="button"
              className="git-more-toggle"
              aria-label={copy.moreActions}
              data-hover-tag={copy.moreActions}
              aria-expanded={more}
              onClick={() => setMore((v) => !v)}
            >
              ⋯
            </button>
          </>
        )}
        <button
          type="button"
          ref={refreshButton}
          aria-disabled={writing || refreshing}
          aria-busy={refreshing}
          onClick={() => {
            if (refreshing || unstage.isPending() || writePending.current) return;
            unstage.clear();
            setMutation(undefined);
            void refresh();
          }}
          aria-label={status.phase === "error" ? copy.retryStatus : copy.refreshStatus}
        >
          <span aria-hidden="true">↻</span>
        </button>
        {!embedded && (
          <button
            type="button"
            ref={close}
            onClick={onClose}
            data-hover-tag={copy.closeWorktree}
            data-hover-key="Esc"
            aria-label={copy.closeWorktree}
          >
            ×
          </button>
        )}
      </header>
      <div className="git-worktree-content">
        {mutation && (
          <Notification type={mutation.phase === "error" ? "error" : "info"}>
            {mutation.text}
          </Notification>
        )}
        {unstage.phase === "working" && <p role="status">{copy.unstaging}</p>}
        {unstage.phase === "done" && <p role="status">{copy.unstagedDone}</p>}
        {unstage.phase === "failed" && (
          <Notification type="error">{copy.unstageUnconfirmed}</Notification>
        )}
        {status.phase === "loading" && (
          <div role="status">
            <LoadingSkeleton scene="changes" label={copy.loadingStatus} />
          </div>
        )}
        {visible !== false && refreshError && (
          <Notification type="error">{refreshError}</Notification>
        )}
        {status.phase === "ready" &&
          (!status.value.isRepository ? (
            <p role="status">{copy.notRepositoryRoot}</p>
          ) : (
            <>
              <div className="git-extra-actions" hidden={!more}>
                <RepositoryActions
                  workspacePath={workspacePath}
                  visible={more && visible !== false}
                />
                {writesAvailable && (
                  <GitMutationForms
                    workspacePath={workspacePath}
                    status={status.value}
                    busy={busy}
                    run={mutate}
                  />
                )}
                <RegisteredGitWorktreeNavigator
                  workspacePath={workspacePath}
                  projectNavigationBlocked={projectNavigationBlocked}
                  onOpenRegisteredWorktree={onOpenRegisteredWorktree}
                />
                <button
                  type="button"
                  aria-expanded={comparisonOpen}
                  aria-controls={comparisonOpen ? comparisonId : undefined}
                  onClick={() => setComparisonOpen((open) => !open)}
                >
                  {copy.historyComparison}
                </button>
                {comparisonOpen && (
                  <GitHistoryComparison id={comparisonId} workspacePath={workspacePath} />
                )}
              </div>
              {onOpenTerminal && (
                <GitPushGuide
                  branch={status.value.branch}
                  upstream={status.value.pushUpstream}
                  blocked={busy || projectNavigationBlocked}
                  onOpenTerminal={onOpenTerminal}
                />
              )}
              {status.value.truncated && <p role="status">{copy.filesTruncated}</p>}
              {!status.value.entries.length && !status.value.truncated && (
                <div className="git-clean" role="status">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 48 56"
                    fill="none"
                    stroke="currentColor"
                    strokeLinejoin="round"
                  >
                    <path d="M8 2h23l10 11v38a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Z M30 2v12h11" />
                    <path strokeWidth="2.6" strokeLinecap="round" d="M16 27h12m-6-6v12m-6 7h12" />
                  </svg>
                  <strong>{copy.noChanges}</strong>
                  <span>{copy.changesHint}</span>
                </div>
              )}
              {groupOrder.map((group) => {
                const entries = byGroup[group];
                if (!entries.length) return null;
                return (
                  <section key={group} aria-label={groups[group]} className="git-worktree-group">
                    <div className="git-worktree-group-heading">
                      <h3>
                        {groups[group]} <span>{entries.length}</span>
                      </h3>
                      {group === "unstaged" &&
                        writesAvailable &&
                        !status.value.truncated &&
                        entries.some((entry) => entry.status === "M") && (
                          <button
                            type="button"
                            className="git-worktree-mutation"
                            aria-disabled={busy}
                            onClick={() => void mutate({ kind: "stage-tracked" })}
                          >
                            {copy.stageEligible}
                          </button>
                        )}
                    </div>
                    <ul>
                      {entries.map((entry) => {
                        const expanded = detail?.group === group && detail.path === entry.path;
                        const ticket =
                          expanded &&
                          !detail?.stale &&
                          detail?.read.phase === "ready" &&
                          group === "staged" &&
                          entry.status === "M" &&
                          !status.value.truncated &&
                          unstage.phase !== "failed"
                            ? detail.read.value.unstageTicket
                            : undefined;
                        return (
                          <li key={entry.path}>
                            {group === "untracked" ? (
                              <div className="git-worktree-row">
                                <FileLabel entry={entry} />
                              </div>
                            ) : (
                              <button
                                type="button"
                                className="git-worktree-row"
                                aria-expanded={expanded}
                                aria-controls={expanded ? detailId : undefined}
                                ref={expanded ? selectedButton : undefined}
                                aria-disabled={writing || refreshing}
                                onClick={() => {
                                  if (writing || refreshing) return;
                                  if (refreshError && !expanded) void refresh();
                                  if (expanded) collapse();
                                  else select({ group, path: entry.path });
                                }}
                              >
                                <FileLabel entry={entry} />
                              </button>
                            )}
                            {expanded && (
                              <div
                                id={detailId}
                                className="git-worktree-detail file-change-entry"
                                role="region"
                                aria-label={copy.diffForPath(groups[group], entry.path)}
                              >
                                {detail.read.phase === "loading" && (
                                  <div role="status">
                                    <LoadingSkeleton scene="diff" label={copy.loadingDiff} />
                                  </div>
                                )}
                                {detail.read.phase === "error" && (
                                  <>
                                    <Notification type="error">{detail.read.message}</Notification>
                                    <button
                                      type="button"
                                      aria-disabled={busy}
                                      onClick={() => {
                                        if (pending()) return;
                                        selectedButton.current?.focus();
                                        select({ group: detail.group, path: detail.path });
                                      }}
                                    >
                                      {copy.retryDiff}
                                    </button>
                                  </>
                                )}
                                {detail.read.phase === "ready" && (
                                  <>
                                    {writesAvailable &&
                                      !detail.stale &&
                                      !ignoreWhitespace &&
                                      group === "unstaged" &&
                                      entry.status === "M" &&
                                      !status.value.truncated &&
                                      !detail.read.value.truncated &&
                                      detail.read.value.text.length <= 65_536 &&
                                      /^@@ /m.test(detail.read.value.text) && (
                                        <>
                                          <button
                                            type="button"
                                            className="git-worktree-mutation"
                                            aria-disabled={busy}
                                            onClick={() => {
                                              if (detail.read.phase === "ready")
                                                void mutate({
                                                  kind: "stage",
                                                  path: entry.path,
                                                  preview: detail.read.value.text,
                                                });
                                            }}
                                          >
                                            {copy.stageFile}
                                          </button>
                                          <button
                                            type="button"
                                            className="git-worktree-mutation"
                                            aria-disabled={busy}
                                            onClick={() => {
                                              if (detail.read.phase === "ready")
                                                void mutate({
                                                  kind: "restore",
                                                  path: entry.path,
                                                  preview: detail.read.value.text,
                                                });
                                            }}
                                          >
                                            {copy.discardEdits}
                                          </button>
                                        </>
                                      )}
                                    {ticket && (
                                      <GitUnstageAction
                                        key={ticket}
                                        path={entry.path}
                                        busy={busy}
                                        onConfirm={() => void unstage.run(entry.path, ticket)}
                                      />
                                    )}
                                    {detail.read.value.truncated && (
                                      <p role="status">{copy.diffTruncated}</p>
                                    )}
                                    {detail.read.value.text ? (
                                      <GitPatchPreview {...detail.read.value} />
                                    ) : (
                                      <p role="status">
                                        {detail.read.value.whitespaceOnly
                                          ? copy.whitespaceOnly
                                          : copy.noDiff}
                                      </p>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })}
            </>
          ))}
      </div>
    </aside>
  );
}
function FileLabel({ entry }: { entry: GitEntry }) {
  return (
    <>
      <span className="git-worktree-status" data-status={entry.status}>
        {entry.status}
      </span>{" "}
      <span className="git-worktree-path">
        {entry.originalPath && (
          <>
            <bdi>{entry.originalPath}</bdi> →{" "}
          </>
        )}
        <bdi>{entry.path}</bdi>
      </span>
    </>
  );
}
