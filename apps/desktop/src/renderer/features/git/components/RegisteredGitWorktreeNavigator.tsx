import { Notification } from "@renderer/features/app/components/Notification";
import { gitMessages as copy } from "../locale";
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
      setError(copy.findWorktreeError);
    } finally {
      pending.current = false;
      setBusy(null);
    }
  }

  async function open(path: string) {
    if (!onOpenRegisteredWorktree || projectNavigationBlocked || pending.current) return;
    const message = copy.openWorktreeError;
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
    <section className="git-worktree-group" aria-label={copy.registeredWorktrees}>
      <h3>{copy.registeredWorktrees}</h3>
      <p>{onOpenRegisteredWorktree ? copy.registeredWorktreesHint : copy.findRegisteredOnly}</p>
      <button type="button" disabled={busy !== null} onClick={() => void discover()}>
        {worktrees ? copy.findAgain : copy.findWorktrees}
      </button>
      {busy && (
        <LoadingSkeleton
          scene={busy === "discover" ? "resource-list" : "control"}
          label={busy === "discover" ? copy.findingWorktrees : copy.openingWorktree}
        />
      )}
      {error && (
        <Notification type="error" onClose={() => setError("")}>
          {error}
        </Notification>
      )}
      {worktrees?.length === 0 && <p role="status">{copy.noOtherWorktrees}</p>}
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
                    {copy.openWorktree} <bdi>{path}</bdi>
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
