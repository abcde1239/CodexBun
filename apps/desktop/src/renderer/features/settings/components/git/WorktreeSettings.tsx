import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { SettingsSelect } from "../controls/SettingsSelect";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  selectedWorktreeSteps,
  type WorktreeCreationSteps,
  validWorktreeDirectoryPrefix,
  type LocalChatWorktreeOptions,
} from "@shared/git/localChatWorktree";
import type { Workspace } from "@shared/workspace/workspace";
import { getRegisteredGitWorktrees } from "@renderer/services/projectTools/gitWorktree";
import {
  archiveManagedWorktree,
  createManagedWorktree,
  getLocalChatWorktreeOptions,
} from "@renderer/services/projectTools/localChatWorktree";
import { workspaceError } from "@renderer/features/workspaces/utils/workspaceError";
import type { SettingsProjectsAdapter } from "../projects/ProjectsSettings";
import { WorktreeEnvironmentReview } from "../projects/WorktreeEnvironmentReview";

import { WorktreeCreationOptions } from "@renderer/features/workspaces/components/WorktreeCreationOptions";

export function WorktreeSettings({
  path,
  projects,
}: {
  path: string;
  projects: SettingsProjectsAdapter;
}) {
  const [trees, setTrees] = useState<Workspace[]>();
  const [options, setOptions] = useState<LocalChatWorktreeOptions>();
  const [steps, setSteps] = useState<WorktreeCreationSteps>({});
  const [branch, setBranch] = useState("");
  const [prefix, setPrefix] = useState("");
  const [reviewPath, setReviewPath] = useState("");
  const prefixHelp = useId();
  const branchHelp = useId();
  const prefixKey = `codexBun.managedWorktreePrefix.v1:${path}`;
  const validPrefix = prefix === "" || validWorktreeDirectoryPrefix(prefix);
  const [refresh, setRefresh] = useState(0);
  const [listError, setListError] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(false);
  const createButton = useRef<HTMLButtonElement>(null);
  const selectBranch = useRef<HTMLSelectElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const nextFocus = useRef<"new" | "branch" | "list" | null>(null);
  const blocked = Boolean(projects.busy || projects.blockedReason);

  useLayoutEffect(() => {
    if (busy || blocked || !nextFocus.current) return;
    const target = {
      new: createButton.current,
      branch: selectBranch.current,
      list: refreshButton.current,
    }[nextFocus.current];
    if (!target || target.disabled) return;
    target.focus({ preventScroll: true });
    nextFocus.current = null;
  }, [busy, blocked, options, trees, listError]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    setListError("");
    setTrees(undefined);
    void getRegisteredGitWorktrees(path).then(
      (result) => {
        if (current) setTrees(result);
      },
      (cause) => {
        if (current) setListError(workspaceError("无法读取工作树列表。", cause));
      },
    );
    return () => {
      current = false;
    };
  }, [path, refresh]);

  async function run(action: () => Promise<void>) {
    if (pending.current || blocked) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setError(workspaceError("工作树操作未完成。", cause));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function refreshAfterChange(notice: string) {
    if (!mounted.current) return;
    setMessage(notice);
    setRefresh((value) => value + 1);
    try {
      await projects.refresh();
    } catch {
      if (mounted.current) setError("操作已完成，项目列表刷新失败。请刷新列表。");
    }
  }
  const base = options?.branches.find((item) => item.ref === branch);
  return (
    <section className="settings-center-section">
      <h3>创建工作树</h3>
      <div className="settings-center-form-row">
        <span>
          <strong>当前项目</strong>
          <span>
            <bdi>{path}</bdi>
          </span>
        </span>
        {!options && (
          <button
            ref={createButton}
            type="button"
            className="settings-center-action"
            disabled={blocked || busy}
            onClick={() =>
              void run(async () => {
                const result = await getLocalChatWorktreeOptions(path);
                if (mounted.current) {
                  nextFocus.current = result.branches.length ? "branch" : null;
                  setBranch("");
                  setSteps({});
                  let saved = "";
                  try {
                    saved = window.localStorage.getItem(prefixKey) ?? "";
                  } catch {
                    // A session can still create a worktree without device preferences.
                  }
                  setPrefix(saved);
                  setOptions(result);
                }
              })
            }
          >
            新建工作树…
          </button>
        )}
      </div>
      {options && (
        <>
          <label className="settings-center-form-row">
            <span>
              <strong>基于本地分支</strong>
              <span id={branchHelp}>检出所选分支的提交，当前对话留在原项目。</span>
            </span>
            <SettingsSelect
              ref={selectBranch}
              aria-label="基于本地分支"
              aria-describedby={branchHelp}
              value={branch}
              options={[
                { value: "", label: "选择分支" },
                ...options.branches.map(({ ref }) => ({
                  value: ref,
                  label: ref.slice("refs/heads/".length),
                })),
              ]}
              disabled={blocked || busy || !options.branches.length}
              onChange={(e) => setBranch(e.currentTarget.value)}
            />
          </label>
          {!options.branches.length && <p role="status">没有包含提交的本地分支。</p>}
          <label className="settings-center-form-row">
            <span>
              <strong>工作树目录命名前缀</strong>
              <span id={prefixHelp}>
                1–19 个英文字母、数字或连字符，以字母或数字开头。留空使用
                chat。成功创建后为此项目记住前缀。
              </span>
            </span>
            <input
              type="text"
              className="settings-text-input settings-path-input"
              aria-label="工作树目录命名前缀"
              value={prefix}
              maxLength={19}
              placeholder="chat"
              spellCheck={false}
              autoComplete="off"
              aria-describedby={prefixHelp}
              aria-invalid={!validPrefix}
              disabled={blocked || busy}
              onChange={(event) => setPrefix(event.currentTarget.value)}
            />
          </label>
          {validPrefix && (
            <p>
              目录名称：
              <bdi>
                {path.split(/[\\/]/).filter(Boolean).at(-1)}-worktree-{prefix || "chat"}-…
              </bdi>
              （确认时显示完整路径）
            </p>
          )}
          <WorktreeCreationOptions
            path={path}
            value={steps}
            onChange={setSteps}
            disabled={blocked || busy}
          />
          {options.truncated && (
            <p role="status">仅显示前 {options.branches.length} 个本地分支。</p>
          )}
          <div className="worktree-settings-actions">
            <button
              type="button"
              className="settings-center-action"
              disabled={busy}
              onClick={() => {
                nextFocus.current = "new";
                setOptions(undefined);
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="settings-center-action"
              disabled={!base || !validPrefix || blocked || busy}
              onClick={() =>
                void run(async () => {
                  if (!base || !validPrefix) return;
                  const created = await createManagedWorktree({
                    workspacePath: path,
                    base,
                    ...selectedWorktreeSteps(steps),
                    ...(prefix && { directoryPrefix: prefix }),
                  });
                  if (!mounted.current) return;
                  if (!created) {
                    setMessage("已取消创建。");
                    return;
                  }
                  setOptions(undefined);
                  setReviewPath(created.path);
                  nextFocus.current = "new";
                  let notice = `已创建并登记工作树 ${created.name}。${created.initialization ?? ""}`;
                  try {
                    if (prefix) window.localStorage.setItem(prefixKey, prefix);
                    else window.localStorage.removeItem(prefixKey);
                  } catch {
                    notice += " 此设备未能保存目录前缀。";
                  }
                  await refreshAfterChange(notice);
                })
              }
            >
              创建并登记
            </button>
          </div>
        </>
      )}
      <div className="settings-heading-actions">
        <h3>已登记的关联工作树</h3>
        <SettingsIconButton
          ref={refreshButton}
          disabled={busy || (!trees && !listError)}
          onClick={() => setRefresh((v) => v + 1)}
          label="刷新列表"
          icon="refresh"
        />
      </div>
      {listError ? (
        <Notification type="error">{listError}</Notification>
      ) : !trees ? (
        <LoadingSkeleton scene="settings-list" label="正在读取工作树" />
      ) : (
        !trees.length && <p>没有其他已登记的关联工作树。</p>
      )}
      {!!trees?.length && (
        <details key={path} open className="settings-worktree-group">
          <summary>
            <bdi>{projects.items.find((item) => item.path === path)?.name || path}</bdi>
            <span>{trees.length} 个工作树</span>
          </summary>
          {trees.map((tree) => (
            <Fragment key={tree.path}>
              <div className="settings-center-form-row">
                <span>
                  <strong>
                    <bdi>{tree.name}</bdi>
                  </strong>
                  <span>
                    <bdi>{tree.path}</bdi>
                  </span>
                </span>
                <div className="worktree-settings-actions">
                  <button
                    type="button"
                    className="settings-center-action"
                    aria-expanded={reviewPath === tree.path}
                    onClick={() => setReviewPath(reviewPath === tree.path ? "" : tree.path)}
                  >
                    准备环境
                  </button>
                  {projects.openWorktree && (
                    <button
                      type="button"
                      className="settings-center-action"
                      disabled={blocked || busy}
                      onClick={() =>
                        void run(async () => {
                          if (!(await projects.openWorktree!(path, tree.path)) && mounted.current)
                            setError("无法切换到该工作树，请刷新列表后重试。");
                        })
                      }
                    >
                      打开
                    </button>
                  )}
                  <button
                    type="button"
                    className="settings-center-action"
                    disabled={blocked || busy}
                    onClick={() =>
                      void run(async () => {
                        if (await archiveManagedWorktree(path, tree.path)) {
                          nextFocus.current = "list";
                          await refreshAfterChange(
                            `已将 ${tree.name} 移出项目列表。文件和会话记录已保留。`,
                          );
                        } else if (mounted.current) setMessage("已取消移出。");
                      })
                    }
                  >
                    移出项目列表…
                  </button>
                </div>
              </div>
              {reviewPath === tree.path && (
                <WorktreeEnvironmentReview source={path} target={tree.path} />
              )}
            </Fragment>
          ))}
        </details>
      )}
      {!!trees?.length && <p>移出后，可通过“添加项目文件夹”重新登记。</p>}
      {(projects.blockedReason || busy || message) && (
        <p role="status">{projects.blockedReason || (busy ? "正在处理…" : message)}</p>
      )}
      {error && <Notification type="error">{error}</Notification>}
    </section>
  );
}
