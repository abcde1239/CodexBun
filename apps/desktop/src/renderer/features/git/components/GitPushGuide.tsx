import type { GitPushUpstream } from "@shared/git/gitWorktree";

type Props = {
  branch: string | null;
  upstream?: GitPushUpstream;
  blocked?: boolean;
  onOpenTerminal: () => void;
};

export function GitPushGuide({ branch, upstream, blocked, onOpenTerminal }: Props) {
  return (
    <details className="git-push-guide">
      <summary>在终端中推送…</summary>
      {branch && upstream ? (
        <>
          <p>
            当前分支 <code>{branch}</code> 的上游是 <code>{upstream.remote}</code> 上的{" "}
            <code>{upstream.ref}</code>。
          </p>
          <p>在终端确认当前目录是此项目、HEAD 与下方提交一致，并核对唯一的推送地址。</p>
          <pre>{`git rev-parse --show-toplevel HEAD\ngit remote get-url --push --all ${upstream.remote}`}</pre>
          <p>核对后，手动运行以下非强推命令。Git 将使用终端中的身份配置。</p>
          <pre>{`git push --no-follow-tags --recurse-submodules=no -- ${upstream.remote} ${upstream.oid}:${upstream.ref}`}</pre>
        </>
      ) : (
        <>
          <p>先确认当前目录中的分支已配置可用的远端上游，再手动推送。</p>
          <pre>
            {
              "git rev-parse --show-toplevel\ngit branch --show-current\ngit rev-parse --symbolic-full-name '@{upstream}'"
            }
          </pre>
        </>
      )}
      <button
        type="button"
        className="git-worktree-mutation"
        disabled={blocked}
        onClick={onOpenTerminal}
      >
        打开终端
      </button>
    </details>
  );
}
