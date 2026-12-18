import type { TurnConnection } from "@shared/conversation/conversation";

export function ConnectionStatus({ connection }: { connection: TurnConnection }) {
  return (
    <details className="turn-connection">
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
          <path d="M2 7Q10 0 18 7M5 10Q10 5.5 15 10M8 13Q10 11 12 13M10 16h.01" />
        </svg>
        <span role="status">{connection.label}</span>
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
      <div>{connection.detail}</div>
    </details>
  );
}
