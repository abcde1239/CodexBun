import { WorktreeCreationOptions } from "@renderer/features/workspaces/components/WorktreeCreationOptions";
import { selectedWorktreeSteps, type WorktreeCreationSteps } from "@shared/git/localChatWorktree";
import { useState } from "react";
import { readCommitInstructions } from "@renderer/features/settings/preferences/gitCommitInstructions";
import type { GitBoundedMutation } from "@shared/git/gitBoundedMutation";
import type { GitWorktreeStatus } from "@shared/git/gitWorktree";

export function GitMutationForms({
  workspacePath,
  status,
  busy,
  run,
}: {
  workspacePath: string;
  status: GitWorktreeStatus;
  busy: boolean;
  run: (action: GitBoundedMutation) => Promise<boolean>;
}) {
  const [message, setMessage] = useState("");
  const [draftNotice, setDraftNotice] = useState("");
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState<WorktreeCreationSteps>({});
  const [name, setName] = useState("");
  const branch = status.branch;
  if (!branch || status.truncated) return null;
  const staged = status.entries.filter((entry) => entry.group === "staged");
  const paths = staged.map((entry) => entry.path);
  const canCommit =
    staged.length > 0 &&
    staged.length <= 12 &&
    paths.join("\n").length <= 420 &&
    staged.every(({ status }) => ["A", "M", "D"].includes(status));
  return (
    <div className="git-mutation-forms">
      {staged.length > 0 && (
        <details>
          <summary>提交暂存内容</summary>
          {canCommit ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!busy && message.trim())
                  void run({ kind: "commit", branch, paths, message: message.trim() }).then(
                    (success) => {
                      if (success) setMessage("");
                    },
                  );
              }}
            >
              <p>
                仅提交当前暂存区的 {paths.length} 个文件；需要在仓库中设置 Git 用户名和邮箱；配置了
                Git 钩子的仓库不支持此操作。
              </p>
              <label>
                提交说明
                <input
                  required
                  maxLength={100}
                  value={message}
                  readOnly={busy}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const instructions = readCommitInstructions();
                  if (instructions === null) {
                    setDraftNotice("无法读取提交说明指令，请在 Git 设置中检查。");
                    return;
                  }
                  const text = [
                    "请只读查看当前项目的暂存差异（git diff --cached），起草一条不超过 100 个字符的单行 Git 提交说明。只回复说明正文，保留仓库和暂存区原状。",
                    instructions && "提交说明的写作要求：\n" + instructions,
                  ]
                    .filter(Boolean)
                    .join("\n\n");
                  let applied = false;
                  window.dispatchEvent(
                    new CustomEvent("codexbun:ask-context", {
                      detail: {
                        workspacePath,
                        text,
                        onApplied: () => {
                          applied = true;
                        },
                      },
                    }),
                  );
                  setDraftNotice(
                    applied
                      ? "已加入聊天草稿。发送后可将回复填入提交说明。"
                      : "请打开此项目可编辑的普通聊天，再起草提交说明。",
                  );
                }}
              >
                在聊天中起草提交说明
              </button>
              {draftNotice && <p role="status">{draftNotice}</p>}
              <button type="submit" aria-disabled={busy} disabled={!message.trim()}>
                确认提交…
              </button>
            </form>
          ) : (
            <p>此处仅支持最多 12 个常规文件的新增、修改或删除。</p>
          )}
        </details>
      )}
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>创建工作树</summary>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy)
              void run({ kind: "worktree", branch, name, ...selectedWorktreeSteps(steps) }).then(
                (success) => {
                  if (success) {
                    setName("");
                    setSteps({});
                  }
                },
              );
          }}
        >
          <p>从当前分支的提交创建分离工作树。父目录取自工作树设置，确认时显示完整路径。</p>
          <label>
            工作树名称
            <input
              required
              maxLength={32}
              pattern="[a-zA-Z0-9][a-zA-Z0-9\-]{0,31}"
              value={name}
              readOnly={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {open && (
            <WorktreeCreationOptions
              path={workspacePath}
              value={steps}
              onChange={setSteps}
              disabled={busy}
            />
          )}
          <button
            type="submit"
            aria-disabled={busy}
            disabled={!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,31}$/.test(name)}
          >
            确认创建…
          </button>
        </form>
      </details>
    </div>
  );
}
