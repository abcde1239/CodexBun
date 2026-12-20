import type { ReactNode, Ref } from "react";
import { CommandChevron } from "./CommandCard";
import { ActivityIcon, type ActivityIconVariant } from "./ActivityIcon";

type Props = {
  kind: "file-change" | "mcp-activity" | "tool-activity" | "collab-activity";
  title: ReactNode;
  status: string;
  label: string;
  children: ReactNode;
  itemId: string;
  detailsRef?: Ref<HTMLDetailsElement>;
  initiallyOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  icon?: ActivityIconVariant;
};

export function ToolCard({
  kind,
  title,
  status,
  label,
  children,
  itemId,
  detailsRef,
  initiallyOpen,
  onOpenChange,
  icon,
}: Props) {
  const mark =
    icon ?? (kind === "file-change" ? "changes" : kind === "mcp-activity" ? "mcp" : "wrench");
  return (
    <details
      ref={detailsRef}
      open={initiallyOpen}
      onToggle={onOpenChange && ((event) => onOpenChange(event.currentTarget.open))}
      className={`command-activity command-activity-item ${kind}`}
      data-status={status}
      data-file-change-id={kind === "file-change" ? itemId : undefined}
      data-mcp-id={kind === "mcp-activity" ? itemId : undefined}
      data-mcp-state={kind === "mcp-activity" ? status : undefined}
    >
      <summary className="command-activity-preview">
        <ActivityIcon variant={mark} />
        <span className="command-activity-preview-text" dir="auto">
          {title}
        </span>
        {status === "inProgress" && (
          <span className="command-activity-state" data-state={status}>
            <span className="chat-sr-only"> · </span>
            <span className="command-activity-sweep">{label}</span>
          </span>
        )}
        <CommandChevron />
      </summary>
      <div className="command-activity-detail">
        {status !== "completed" && status !== "inProgress" && (
          <span className="command-activity-state">{label}</span>
        )}
        {children}
      </div>
    </details>
  );
}

export function ToolOutput({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="command-activity-shell-title">{label}</div>
      <div className="command-activity-transcript" role="region" aria-label={label} tabIndex={0}>
        <pre>{text}</pre>
      </div>
    </div>
  );
}
