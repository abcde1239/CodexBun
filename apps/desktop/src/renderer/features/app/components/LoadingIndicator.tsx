import "./loading-indicator.css";

export function LoadingIndicator({ label }: { label?: string }) {
  return (
    <span className="loading-indicator" aria-hidden={!label || undefined}>
      <span className="loading-indicator-placeholder" aria-hidden="true" />
      {label && (
        <span className="chat-sr-only" role="status">
          {label}
        </span>
      )}
    </span>
  );
}
