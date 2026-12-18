import type { Ref } from "react";
import { ChevronIcon } from "@renderer/features/app/components/ChevronIcon";
import { FileDiff } from "./FileDiff";
import { WrittenTextSnapshot } from "../messages/WrittenTextSnapshot";
import { ToolCard } from "../activity/ToolCard";
import { fileActivityStatus, type FileChangeItem } from "../../utils/timelineItems";

export const fileStatusLabels = {
  inProgress: "处理中",
  completed: "已完成",
  failed: "变更失败",
  declined: "已拒绝",
  unknown: "结果未知",
};
const operations = { add: "新增", delete: "删除", update: "修改" };

export function FileChangeCard({
  item,
  turnPending,
  detailsRef,
}: {
  item: FileChangeItem;
  turnPending: boolean;
  detailsRef?: Ref<HTMLDetailsElement>;
}) {
  const { changes } = item;
  const status = fileActivityStatus(item, turnPending);
  return (
    <ToolCard
      kind="file-change"
      itemId={item.itemId}
      detailsRef={detailsRef}
      title={
        <span>
          {changes.length === 1 ? `文件变更：${changes[0].path}` : `文件变更（${changes.length}）`}
        </span>
      }
      status={status}
      label={fileStatusLabels[status]}
    >
      <FileChangeDetails
        changes={changes}
        showWrittenSnapshots={item.final && status === "completed"}
      />
    </ToolCard>
  );
}

export function FileChangeDetails({
  changes,
  showWrittenSnapshots = false,
}: Pick<FileChangeItem, "changes"> & {
  showWrittenSnapshots?: boolean;
}) {
  return (
    <>
      {changes.length === 0 && <p>引擎尚未提供文件明细。</p>}
      {changes.map((change, index) => {
        const dest = change.operation === "update" ? change.movePath : null;
        return (
          <div className="file-change-entry" key={`${change.path}:${index}`}>
            <p>
              <strong>{dest !== null ? "移动" : operations[change.operation]}</strong>{" "}
              <code>{change.path}</code>
              {dest !== null && (
                <>
                  {" "}
                  <ChevronIcon className="file-move-chevron" />
                  <span className="chat-sr-only">至</span> <code>{dest}</code>
                </>
              )}
            </p>
            {showWrittenSnapshots && change.operation === "add" && change.writtenTextSnapshot ? (
              <WrittenTextSnapshot text={change.diff} />
            ) : change.diff ? (
              <FileDiff operation={change.operation} diff={change.diff} />
            ) : (
              <p>未提供差异内容</p>
            )}
          </div>
        );
      })}
    </>
  );
}
