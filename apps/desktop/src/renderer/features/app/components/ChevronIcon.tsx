export function ChevronIcon({
  direction = "right",
  className,
}: {
  direction?: "right" | "left" | "down";
  className?: string;
}) {
  const paths = { right: "m6 4 4 4-4 4", left: "m10 4-4 4 4 4", down: "m4 6 4 4 4-4" };
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[direction]} />
    </svg>
  );
}
