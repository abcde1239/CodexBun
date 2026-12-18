import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { TurnChangePreview } from "./TurnChangePreview";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import type { ChatItem } from "../../utils/timelineItems";
import { summarizeTurnChanges } from "../../utils/turnChanges";

const previewCount = 3;

export function ChangeCounts({ lines }: { lines: { added: number; removed: number } }) {
  return (
    <span
      className="turn-change-counts"
      aria-label={`新增 ${lines.added} 行，删除 ${lines.removed} 行`}
    >
      <span>+{lines.added}</span> <span>−{lines.removed}</span>
    </span>
  );
}

export function TurnChangeSummary({
  items,
  workspacePath,
  opened,
  previewEnabled,
  disabled,
  onReview,
}: {
  items: readonly ChatItem[];
  workspacePath: string;
  opened: boolean;
  previewEnabled: boolean;
  disabled: boolean;
  onReview: (trigger: HTMLButtonElement, path?: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const dismiss = useCallback(() => setAnchor(null), []);
  const canPreview = previewEnabled && !disabled;
  useLayoutEffect(() => {
    if (!canPreview) dismiss();
  }, [canPreview, dismiss]);
  const { hasRecords, files, lines } = useMemo(
    () => summarizeTurnChanges(items, workspacePath),
    [items, workspacePath],
  );
  if (!hasRecords) return null;
  const row = (file: (typeof files)[number]) => {
    const { path, lines } = file;
    const folderEnd = path.lastIndexOf("/") + 1;
    return (
      <li
        key={path}
        onMouseLeave={dismiss}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) dismiss();
        }}
      >
        <button
          className="turn-change-file"
          type="button"
          title={canPreview ? undefined : path}
          data-path={path}
          onPointerEnter={(event) => {
            if (canPreview && event.pointerType === "mouse") setAnchor(event.currentTarget);
          }}
          onFocus={(event) => {
            if (canPreview && event.currentTarget.matches(":focus-visible"))
              setAnchor(event.currentTarget);
          }}
          disabled={disabled}
          onClick={(event) => {
            dismiss();
            onReview(event.currentTarget, path);
          }}
        >
          <bdi>
            <span>{path.slice(0, folderEnd)}</span>
            <strong>{path.slice(folderEnd)}</strong>
          </bdi>
          {lines && <ChangeCounts lines={lines} />}
        </button>
        {canPreview && anchor?.dataset.path === path && (
          <TurnChangePreview
            file={file}
            anchor={anchor}
            onDismiss={dismiss}
            counts={lines && <ChangeCounts lines={lines} />}
          />
        )}
      </li>
    );
  };
  return (
    <div className="turn-change-summary">
      <div className="turn-change-heading">
        <span className="turn-change-icon">
          <ToolIcon name="turn-review" />
        </span>
        <div>
          <strong>{files.length ? `已编辑 ${files.length} 个文件` : "文件变更记录"}</strong>
          {lines && <ChangeCounts lines={lines} />}
        </div>
        <button
          className="turn-review-trigger"
          type="button"
          disabled={disabled}
          aria-expanded={opened}
          onClick={(event) => onReview(event.currentTarget)}
        >
          查看变更
        </button>
      </div>
      {files.length > 0 && <ul>{files.slice(0, previewCount).map(row)}</ul>}
      {files.length > previewCount && (
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>
            {expanded ? "收起文件" : `再显示 ${files.length - previewCount} 个文件`}
          </summary>
          <ul>{files.slice(previewCount).map(row)}</ul>
        </details>
      )}
    </div>
  );
}
