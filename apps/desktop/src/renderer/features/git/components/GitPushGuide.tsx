import { gitMessages as copy } from "../locale";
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
      <summary>{copy.pushInTerminal}</summary>
      {branch && upstream ? (
        <>
          <p>
            {copy.upstreamPrefix}
            <code>{branch}</code>
            {copy.upstreamRemote}
            <code>{upstream.remote}</code>
            {copy.upstreamRef}
            <code>{upstream.ref}</code>
            {copy.upstreamSuffix}
          </p>
          <p>{copy.verifyPushTarget}</p>
          <pre>{`git rev-parse --show-toplevel HEAD\ngit remote get-url --push --all ${upstream.remote}`}</pre>
          <p>{copy.runPush}</p>
          <pre>{`git push --no-follow-tags --recurse-submodules=no -- ${upstream.remote} ${upstream.oid}:${upstream.ref}`}</pre>
        </>
      ) : (
        <>
          <p>{copy.verifyUpstream}</p>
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
        {copy.openTerminal}
      </button>
    </details>
  );
}
