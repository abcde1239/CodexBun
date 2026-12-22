import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { GitComparisonTip } from "@shared/git/gitComparison.ts";
import { WorktreeCreationOptions } from "./WorktreeCreationOptions";
import type {
  WorktreeCreationSteps,
  LocalChatWorktreeOptions,
} from "@shared/git/localChatWorktree.ts";
import { getLocalChatWorktreeOptions } from "@renderer/services/projectTools/localChatWorktree";
import { workspaceError } from "../utils/workspaceError";

export function LocalChatWorktreeDialog({
  name,
  path,
  select,
  onClose,
}: {
  name: string;
  path: string;
  select: (tip: GitComparisonTip, steps?: WorktreeCreationSteps) => Promise<boolean>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const branchId = useId();
  const [attempt, setAttempt] = useState(0);
  const [options, setOptions] = useState<LocalChatWorktreeOptions>();
  const [steps, setSteps] = useState<WorktreeCreationSteps>({});
  const [branch, setBranch] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node?.open) node?.showModal();
    cancel.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    void getLocalChatWorktreeOptions(path).then(
      (result) => {
        if (active) setOptions(result);
      },
      (cause) => {
        if (active) setError(workspaceError("无法读取本地分支。", cause));
      },
    );
    return () => {
      active = false;
    };
  }, [path, attempt]);

  const base = options?.branches.find((item) => item.ref === branch);
  async function create() {
    if (!base || pending.current) return;
    pending.current = true;
    setCreating(true);
    try {
      await select(base, steps);
    } finally {
      // Window routing reports any partial success (including the actual path).
      onClose();
    }
  }

  return (
    <dialog
      ref={dialog}
      className="local-chat-worktree-dialog external-web-link-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={creating || undefined}
      onClose={onClose}
      onCancel={(event) => {
        if (pending.current) event.preventDefault();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <h1 id={titleId}>新建本地工作树</h1>
      <p id={descriptionId}>
        从 <bdi>{name}</bdi>{" "}
        的本地分支提交创建独立目录，再打开新聊天。原分支和未提交的改动留在当前项目，默认不运行设置脚本。
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label htmlFor={branchId}>基于本地分支</label>
        <select
          id={branchId}
          value={branch}
          disabled={creating || !options?.branches.length}
          onChange={(event) => setBranch(event.currentTarget.value)}
        >
          <option value="">选择分支</option>
          {options?.branches.map(({ ref }) => (
            <option key={ref} value={ref}>
              {ref.slice(11)}
            </option>
          ))}
        </select>
        {!options && !error && <LoadingSkeleton scene="control" label="正在读取本地分支" />}
        {options && !options.branches.length && <p role="status">没有包含提交的本地分支。</p>}
        {options?.truncated && (
          <p role="status">分支较多，仅显示前 {options.branches.length} 个。</p>
        )}
        {options && (
          <WorktreeCreationOptions
            path={path}
            value={steps}
            onChange={setSteps}
            disabled={creating}
          />
        )}
        {creating && <p role="status">正在等待应用内审批并创建工作树…</p>}
        {error && <Notification type="error">{error}</Notification>}
        <div className="external-web-link-actions">
          {error && (
            <button
              type="button"
              onClick={() => {
                setError("");
                setAttempt((value) => value + 1);
              }}
            >
              重试
            </button>
          )}
          <button
            ref={cancel}
            type="button"
            disabled={creating}
            onClick={() => dialog.current?.close()}
          >
            取消
          </button>
          <button type="submit" disabled={!base || creating}>
            创建并打开
          </button>
        </div>
      </form>
    </dialog>
  );
}
