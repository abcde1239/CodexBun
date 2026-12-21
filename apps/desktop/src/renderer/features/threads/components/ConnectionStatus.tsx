import type { TurnConnection } from "@shared/conversation/conversation";

import type { RetryHistory } from "../utils/retryHistory";

export function RetryReasons({ history }: { history: RetryHistory }) {
  return (
    <div className="retry-reasons">
      {history.reasons.map(({ detail, count }, index) => (
        <div key={index}>
          {detail}
          {count > 1 && <span> ×{count}</span>}
        </div>
      ))}
    </div>
  );
}

export function ConnectionStatus({
  connection,
  history,
  duration,
}:
  | { connection: TurnConnection; history?: RetryHistory; duration?: never }
  | { connection?: never; history: RetryHistory; duration?: string }) {
  const retrying = connection?.label.startsWith("正在重新连接");
  return (
    <details
      className={connection ? "turn-connection" : "turn-connection retry-history"}
      open={Boolean(retrying)}
      data-retrying={retrying || undefined}
    >
      <summary>
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        >
          <path d="M2 7Q10 0 18 7" />
          <path d="M5 10Q10 5.5 15 10" />
          <path d="M8 13Q10 11 12 13" />
          <path d="M10 16h.01" />
        </svg>
        {connection ? (
          <span role="status" className={retrying ? "activity-sweep" : undefined}>
            {connection.label}
          </span>
        ) : (
          <span>
            {duration && `用时 ${duration} · `}重新连接 {history.total} 次
          </span>
        )}
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="m4 6 4 4 4-4" />
        </svg>
      </summary>
      {history && (!connection || retrying) ? (
        <RetryReasons history={history} />
      ) : (
        <div>{connection?.detail}</div>
      )}
    </details>
  );
}
