export function ComputerIcon({ className = "computer-icon" }: { className?: string }) {
  return (
    <svg
      className={className}
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="2" y="3.5" width="20" height="14" rx="2" />
      <path d="M12 17.5v3.5m-4 0h8" />
    </svg>
  );
}
