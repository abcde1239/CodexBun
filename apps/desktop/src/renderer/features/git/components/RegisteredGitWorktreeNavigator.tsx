import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useRef, useState } from "react";
import type { Workspace } from "@shared/workspace/workspace";
import { getRegisteredGitWorktrees } from "../../../services/projectTools/gitWorktree";

export type OpenRegisteredWorktree = (
  workspacePath: string,
  worktreePath: string,
) => Promise<boolean>;

export function RegisteredGitWorktreeNavigator({
  workspacePath,
  projectNavigationBlocked,
  onOpenRegisteredWorktree,
}: {
  workspacePath: string;
  projectNavigationBlocked?: boolean;
  onOpenRegisteredWorktree?: OpenRegisteredWorktree;
}) {
  const [worktrees, setWorktrees] = useState<Workspace[]>();
  const [busy, setBusy] = useState<"discover" | "open" | null>(null);
  const [error, setError] = useState("");
  const pending = useRef(false);

  async function discover() {
    if (pending.current) return;
    pending.current = true;
    setBusy("discover");
    setWorktrees(undefined);
    setError("");
    try {
      setWorktrees(await getRegisteredGitWorktrees(workspacePath));
    } catch {
      setError("无法查找工作树，请重试。");
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  async function open(path: string) {
    if (!onOpenRegisteredWorktree || projectNavigationBlocked || pending.current) return;
    const message = "无法打开该工作树，请重新查找。若当前项目无法切换，请稍后重试。";
    pending.current = true;
    setBusy("open");
    setError("");
    try {
      if (!(await onOpenRegisteredWorktree(workspacePath, path))) setError(message);
    } catch {
      setError(message);
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  return (
    <section className="git-worktree-group" aria-label="已登记的关联工作树">
      <h3>已登记的关联工作树</h3>
      <p>
        {onOpenRegisteredWorktree
          ? "打开已登记为项目的工作树。可在设置的 Worktrees 页创建工作树。"
          : "当前面板仅支持查找已登记的关联工作树。"}
      </p>
      <button type="button" disabled={busy !== null} onClick={() => void discover()}>
        {worktrees ? "重新查找工作树" : "查找工作树"}
      </button>
      {busy && (
        <LoadingSkeleton
          scene={busy === "discover" ? "resource-list" : "control"}
          label={busy === "discover" ? "正在查找工作树" : "正在打开工作树"}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {worktrees?.length === 0 && <p role="status">没有找到其他已登记的关联工作树。</p>}
      {!!worktrees?.length && (
        <ul>
          {worktrees.map(({ path }) => (
            <li key={path}>
              {onOpenRegisteredWorktree ? (
                <button
                  type="button"
                  className="git-worktree-row"
                  disabled={busy !== null || projectNavigationBlocked}
                  onClick={() => void open(path)}
                >
                  <span className="git-worktree-path">
                    打开 <bdi>{path}</bdi>
                  </span>
                </button>
              ) : (
                <div className="git-worktree-row">
                  <bdi className="git-worktree-path">{path}</bdi>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
