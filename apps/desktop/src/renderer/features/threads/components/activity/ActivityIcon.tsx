import type { ReactNode } from "react";
import "./command-activity.css";
import "./activity-icon.css";

const reviewMark = (
  <>
    <rect x="4" y="3" width="16" height="18" rx="3" />
    <path d="M9 9h6m-3-3v6m-3 4h6" />
  </>
);

// Keep the settled outlines. Motion either moves one part or adds a stroke inside the mark.
const marks = {
  terminal: (
    <>
      <rect x="1.75" y="1.75" width="12.5" height="12.5" rx="2.5" />
      <path data-activity-part="terminal-prompt" d="m4.75 5.7 2 2.15-2 2.15M8.75 10.2H11" />
      <path
        data-activity-part="terminal-line"
        data-activity-extra=""
        pathLength="1"
        d="M4.5 8H10"
      />
      <path
        data-activity-part="terminal-line"
        data-activity-extra=""
        pathLength="1"
        d="M4.5 11H11.5"
      />
    </>
  ),
  read: (
    <>
      <path d="M5 3h9l5 5v13H5z M14 3v5h5" />
      <path data-activity-part="read-scan" data-activity-extra="" d="M8 10h8" />
    </>
  ),
  list: (
    <>
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
      <path data-activity-part="list-first" data-activity-extra="" d="M7 11h9" />
      <path data-activity-part="list-second" data-activity-extra="" d="M7 16h6" />
    </>
  ),
  search: (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m15 15 5 5" />
      <path data-activity-part="search-sweep" data-activity-extra="" d="M10 10V6" />
    </>
  ),
  changes: (
    <>
      <circle cx="7" cy="5" r="2" />
      <circle cx="7" cy="19" r="2" />
      <circle data-activity-part="changes-node" cx="17" cy="8" r="2" />
      <path data-activity-part="changes-branch" d="M7 7v10m0-3c5 0 10-1 10-4" />
    </>
  ),
  mcp: (
    <>
      <rect x="3" y="4" width="18" height="6" rx="2" />
      <rect x="3" y="14" width="18" height="6" rx="2" />
      <path d="M7 7h.01M7 17h.01" />
      <path data-activity-part="mcp-request" d="M11 7h6" />
      <path data-activity-part="mcp-response" d="M11 17h6" />
    </>
  ),
  wrench: (
    <path
      data-activity-part="wrench-turn"
      d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-7 7a2.1 2.1 0 0 1-3-3l7-7a6 6 0 0 1 7.9-7.9l-3.8 3.8Z"
    />
  ),
  reasoning: (
    <path
      data-activity-part="reasoning-spark"
      d="M12 3c.8 5.1 3.9 8.2 9 9-5.1.8-8.2 3.9-9 9-.8-5.1-3.9-8.2-9-9 5.1-.8 8.2-3.9 9-9Z"
    />
  ),
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="m4 13 4-4 10 11" />
      <circle data-activity-part="image-sun" cx="15" cy="9" r="2" />
    </>
  ),
  dynamic: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path data-activity-part="dynamic-pane" d="M15 4v16" />
    </>
  ),
  hook: (
    <>
      <path d="M19 5v6a3 3 0 0 1-3 3H5" />
      <path data-activity-part="hook-return" d="m10 9-5 5 5 5" />
    </>
  ),
  review: (
    <>
      {reviewMark}
      <path
        data-activity-part="review-brackets"
        data-activity-extra=""
        d="M6.5 14v4.5h2.5m6 0h2.5V14"
        pathLength={1}
      />
    </>
  ),
  plan: (
    <>
      {reviewMark}
      <path data-activity-part="plan-first" data-activity-extra="" d="M7 17v-3" />
      <path data-activity-part="plan-second" data-activity-extra="" d="M17 13v-3" />
      <path data-activity-part="plan-third" data-activity-extra="" d="M15 6h2" />
    </>
  ),
  collab: (
    <>
      <rect x="4" y="7" width="16" height="13" rx="4" />
      <path data-activity-part="collab-antenna" d="M12 7V4m-2 0h4" />
      <path d="M8.5 13h.01m7 0h.01M10 17h4M2 12v3m20-3v3" />
    </>
  ),
  computer: (
    <>
      <rect x="2" y="3.5" width="20" height="14" rx="2" />
      <path d="M12 17.5v3.5m-4 0h8" />
      <path data-activity-part="computer-pointer" data-activity-extra="" d="m7 13v-6l5 4-3 .3Z" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type ActivityIconVariant = keyof typeof marks;

export function ActivityIcon({ variant }: { variant: ActivityIconVariant }) {
  return (
    <svg
      className="command-activity-icon"
      data-activity-icon={variant}
      viewBox={variant === "terminal" ? "0 0 16 16" : "0 0 24 24"}
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {marks[variant]}
    </svg>
  );
}
