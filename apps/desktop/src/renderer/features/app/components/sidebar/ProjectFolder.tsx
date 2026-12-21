export function ProjectFolder({ expanded }: { expanded: boolean }) {
  return (
    <svg
      className="sidebar-folder"
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    >
      <path
        d={
          expanded
            ? "M3 17V6a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v2M3 18l2-7h16l-2 8H4Z"
            : "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"
        }
      />
    </svg>
  );
}
