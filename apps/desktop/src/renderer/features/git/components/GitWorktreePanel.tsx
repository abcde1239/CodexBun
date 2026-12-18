import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { RepositoryActions } from "./RepositoryActions";
import { useEffect, useId, useRef, useState } from "react";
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
  staged: "已暂存",
  unstaged: "未暂存",
  untracked: "未跟踪",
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
  const { status, detail, refresh, refreshing, select, collapse } = useGitWorktree(
    workspacePath,
    preloadFirstDiff,
    visible,
  );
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
  const writesAvailable = status.phase === "ready" && status.value.boundedWrites;
  const writing = unstage.busy || mutation?.phase === "busy";
  const busy = refreshing || writing;
  const pending = () => refreshing || unstage.isPending() || writePending.current;
  async function mutate(action: GitBoundedMutation) {
    if (pending()) return false;
    writePending.current = true;
    setMutation({ phase: "busy", text: "等待应用内审批并处理 Git 操作…" });
    try {
      const result = await runBoundedGitMutation(workspacePath, action);
      if (result.outcome === "cancelled") {
        setMutation({
          phase: "cancelled",
          text: action.kind === "worktree" ? "已取消创建工作树。" : "已取消，未写入 Git。",
        });
        return false;
      }
      let text: string;
      switch (result.outcome) {
        case "staged":
          text = "已暂存文件。";
          break;
        case "staged-tracked":
          text = `已暂存 ${result.count} 个文本文件。`;
          break;
        case "restored":
          text = "已还原未暂存的编辑。";
          break;
        case "committed":
          text = "已提交暂存内容。";
          break;
        case "worktree-created":
          text = `已创建分离工作树：${result.path}。可通过项目选择器打开。${result.initialization ?? ""}`;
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
            : "Git 操作未能确认完成。请刷新并检查仓库及目标位置；不会自动重试。",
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
      aria-label="Git 工作树"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.stopPropagation();
          event.preventDefault();
          onClose();
        }
      }}
    >
      <header className="git-worktree-heading">
        <h2>Git 工作树</h2>
        {status.phase === "ready" && status.value.isRepository && (
          <>
            <span className="git-worktree-branch" aria-label="当前分支">
              <bdi>{status.value.branch ?? "无分支名称"}</bdi>
            </span>
            <button
              type="button"
              className="git-more-toggle"
              aria-label="更多 Git 操作"
              data-hover-tag="更多 Git 操作"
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
          aria-disabled={writing}
          onClick={() => {
            if (unstage.isPending() || writePending.current) return;
            unstage.clear();
            setMutation(undefined);
            void refresh();
          }}
          aria-label={status.phase === "error" ? "重试读取 Git 状态" : "刷新 Git 状态"}
        >
          <span aria-hidden="true">↻</span>
        </button>
        {!embedded && (
          <button
            type="button"
            ref={close}
            onClick={onClose}
            data-hover-tag="关闭 Git 工作树"
            data-hover-key="Esc"
            aria-label="关闭 Git 工作树"
          >
            ×
          </button>
        )}
      </header>
      <div className="git-worktree-content">
        {mutation && <p role={mutation.phase === "error" ? "alert" : "status"}>{mutation.text}</p>}
        {unstage.phase === "working" && <p role="status">正在取消暂存…</p>}
        {unstage.phase === "done" && <p role="status">已取消暂存。</p>}
        {unstage.phase === "failed" && (
          <p role="alert">无法确认取消暂存结果。请手动刷新并检查暂存区；不会自动重试。</p>
        )}
        {status.phase === "loading" && (
          <div role="status">
            <LoadingSkeleton scene="changes" label="正在读取 Git 状态…" />
          </div>
        )}
        {status.phase === "error" && <p role="alert">{status.message}</p>}
        {status.phase === "ready" &&
          (!status.value.isRepository ? (
            <p role="status">
              当前项目不是 Git 仓库根目录。选择项目时，请选择包含 .git
              的仓库根目录，而不是它的子目录。
            </p>
          ) : (
            <>
              <div className="git-extra-actions" hidden={!more}>
                <RepositoryActions workspacePath={workspacePath} visible={more} />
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
                  历史比较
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
              {status.value.truncated && <p role="status">文件列表已截断，仅显示部分结果。</p>}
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
                  <strong>尚无文件更改</strong>
                  <span>此项目中的更改将显示在此处。</span>
                </div>
              )}
              {groupOrder.map((group) => {
                const entries = status.value.entries.filter((entry) => entry.group === group);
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
                            暂存符合条件的文本更改…
                          </button>
                        )}
                    </div>
                    <ul>
                      {entries.map((entry) => {
                        const expanded = detail?.group === group && detail.path === entry.path;
                        const ticket =
                          expanded &&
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
                                aria-disabled={busy}
                                onClick={() => {
                                  if (pending()) return;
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
                                aria-label={`${groups[group]}差异：${entry.path}`}
                              >
                                {detail.read.phase === "loading" && (
                                  <div role="status">
                                    <LoadingSkeleton scene="diff" label="正在读取文件差异…" />
                                  </div>
                                )}
                                {detail.read.phase === "error" && (
                                  <>
                                    <p role="alert">{detail.read.message}</p>
                                    <button
                                      type="button"
                                      aria-disabled={busy}
                                      onClick={() => {
                                        if (pending()) return;
                                        selectedButton.current?.focus();
                                        select({ group: detail.group, path: detail.path });
                                      }}
                                    >
                                      重试读取差异
                                    </button>
                                  </>
                                )}
                                {detail.read.phase === "ready" && (
                                  <>
                                    {writesAvailable &&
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
                                            暂存此文件…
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
                                            还原未暂存的编辑…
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
                                      <p role="status">差异已截断，仅显示部分内容。</p>
                                    )}
                                    {detail.read.value.text ? (
                                      <GitPatchPreview {...detail.read.value} />
                                    ) : (
                                      <p role="status">
                                        {detail.read.value.whitespaceOnly
                                          ? "仅有空白变化，已在预览中隐藏。"
                                          : "没有可显示的差异内容。"}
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
