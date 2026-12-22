import { memo, useEffect, useState } from "react";
import { completedReplies, turnActivityRows, turnDuration } from "../../utils/turnActivity";
import { formatTurnDuration } from "../../utils/formatTurnDuration";
import type { ChatState } from "../../state/chatState";

function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return `${hours ? `${hours}:${String(minutes).padStart(2, "0")}` : minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export const CompletedTurnFooter = memo(function CompletedTurnFooter({
  turn,
}: {
  turn: ChatState["turns"][number];
}) {
  const [result, setResult] = useState<"已复制" | "无法复制回复" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(null), 2200);
    return () => window.clearTimeout(timer);
  }, [result]);
  if (turn.status !== "completed") return null;
  const replies = completedReplies(turn);
  const duration = turnActivityRows(turn).some(({ fold }) => fold) ? undefined : turnDuration(turn);
  if (!replies.length)
    return duration === undefined ? null : (
      <p className="chat-turn-duration">用时 {formatTurnDuration(duration)}</p>
    );
  const timeLabel = duration === undefined ? undefined : `用时 ${formatTurnDuration(duration)}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(replies.map((item) => item.text).join("\n\n"));
      setResult("已复制");
    } catch {
      setResult("无法复制回复");
    }
  }
  return (
    <div className="chat-turn-actions" role="group" aria-label="回复操作">
      <button
        type="button"
        onClick={() => void copy()}
        aria-label="复制回复"
        data-hover-tag="复制回复"
      >
        <svg aria-hidden="true" viewBox="0 0 20 20">
          {result === "已复制" ? (
            <path d="m4.5 10 3.5 3.5 7.5-7" />
          ) : (
            <>
              <rect x="6.5" y="6.5" width="10" height="10" rx="2" />
              <path d="M3.5 12V5.5a2 2 0 0 1 2-2H12" />
            </>
          )}
        </svg>
      </button>
      {duration !== undefined && (
        <span className="chat-turn-time" aria-label={timeLabel} title={timeLabel}>
          {elapsed(duration)}
        </span>
      )}
      <span
        className={result === "无法复制回复" ? "chat-turn-action-status" : "chat-sr-only"}
        role="status"
      >
        {result}
      </span>
    </div>
  );
});
