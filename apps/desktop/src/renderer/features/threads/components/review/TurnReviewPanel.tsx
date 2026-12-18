import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { ChatState } from "../../state/chatState";
import { turnChangePath } from "../../utils/turnChanges";
import { ReviewFileRow } from "./ReviewFileRow";
import { fileActivityStatus } from "../../utils/timelineItems";
import { fileStatusLabels } from "./FileChangeCard";

// Like CodexMonitor's PanelShell, this is a separate reading surface. Its source is
// the selected turn, not a Git worktree or a pending approval request.
export function TurnReviewPanel({
  turn,
  workspacePath,
  navigationEnabled,
  filePath,
  embedded = false,
  summaryButton,
  onClose,
  onOpenFile,
}: {
  turn: ChatState["turns"][number];
  workspacePath: string;
  navigationEnabled?: boolean;
  filePath?: string;
  embedded?: boolean;
  onClose: () => void;
  onOpenFile?: (path: string) => void;
  summaryButton?: ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    (close.current ?? panel.current)?.focus({ preventScroll: true });
  }, [turn.requestId, filePath]);
  const items = turn.items.filter((item) => item.kind === "fileChange");
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      className="turn-review"
      data-embedded={embedded || undefined}
      aria-label="本回合变更"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {(!embedded || summaryButton) && (
        <div className="turn-review-heading">
          {summaryButton}
          {!embedded && (
            <button
              ref={close}
              type="button"
              onClick={onClose}
              aria-label="关闭变更面板"
              data-hover-tag="关闭变更面板"
              data-hover-key="Esc"
            >
              ×
            </button>
          )}
        </div>
      )}
      <div className="turn-review-list">
        {items.map((item) => {
          const status = fileActivityStatus(item, turn.status === "pending");
          if (!item.changes.length)
            return <p key={item.itemId}>{fileStatusLabels[status]} · 引擎尚未提供文件明细。</p>;
          return item.changes.map((change, index) => {
            const path = turnChangePath(change.path, workspacePath);
            if (filePath && path !== filePath) return null;
            const destination =
              change.operation === "update" && change.movePath
                ? turnChangePath(change.movePath, workspacePath)
                : undefined;
            return (
              <ReviewFileRow
                key={JSON.stringify([
                  workspacePath,
                  turn.requestId,
                  item.itemId,
                  index,
                  path,
                  destination,
                ])}
                navigationWorkspace={navigationEnabled ? workspacePath : undefined}
                onOpenFile={onOpenFile}
                change={change}
                path={path}
                destination={destination}
                status={status}
                initiallyOpen={Boolean(filePath)}
              />
            );
          });
        })}
      </div>
    </aside>
  );
}
