import { useId, useState } from "react";
import type { FileChange, FileChangeStatus } from "@shared/conversation/conversation";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { ReviewCode } from "./ReviewCode";
import { reviewSourceFile } from "@shared/workspace/projectReview";
import { lineCount } from "../../utils/turnChanges";
import { ChangeCounts } from "./TurnChangeSummary";
import { fileStatusLabels } from "./FileChangeCard";

export function ReviewFileRow({
  change,
  path,
  destination,
  status,
  initiallyOpen,
  onOpenFile,
  navigationWorkspace,
}: {
  change: FileChange;
  path: string;
  destination?: string;
  status: FileChangeStatus | "unknown";
  initiallyOpen: boolean;
  onOpenFile?: (path: string) => void;
  navigationWorkspace?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const filename = path.slice(path.lastIndexOf("/") + 1);
  const extension = /\.([\w]{1,6})$/u.exec(filename)?.[1] ?? "";
  const counts = lineCount(change);
  const target = destination ?? path;
  const canOpen =
    onOpenFile &&
    status === "completed" &&
    change.operation !== "delete" &&
    target
      .split("/")
      .every((part) => part && part !== ".." && part !== "." && !/[<>:"|?*\p{Cc}]/u.test(part));
  return (
    <div className="review-file">
      <div className="review-file-bar">
        <button
          type="button"
          className="review-file-heading"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          title={destination ? path + " → " + destination : path}
        >
          <span className="review-file-ext" aria-hidden="true">
            {extension.toUpperCase() || "·"}
          </span>
          <bdi className="review-file-path" dir="ltr">
            <span>{path.slice(0, path.length - filename.length)}</span>
            {filename}
            {destination && " → " + destination}
          </bdi>
          <span className="review-chevron" aria-hidden="true" />
          {status !== "completed" && <small>{fileStatusLabels[status]}</small>}
          {counts && <ChangeCounts lines={counts} />}
        </button>
        {canOpen && (
          <button
            className="review-open-file"
            type="button"
            aria-label={`在标签页中打开文件 ${target}`}
            title="在标签页中打开文件"
            onClick={() => onOpenFile(target)}
          >
            <ToolIcon name="open-file" />
          </button>
        )}
      </div>
      <div id={id} hidden={!open}>
        {open && (
          <ReviewCode
            change={change}
            extension={extension}
            navigation={
              navigationWorkspace &&
              status === "completed" &&
              change.operation !== "delete" &&
              reviewSourceFile(target)
                ? { workspacePath: navigationWorkspace, path: target }
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
