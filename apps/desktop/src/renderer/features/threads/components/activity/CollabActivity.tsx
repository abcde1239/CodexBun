import type { CollabItem } from "../../utils/timelineItems";
import { ToolCard } from "./ToolCard";
import "./command-activity.css";

import { collabLabels as toolLabels } from "@codexbun/presentation";
const statusLabels: Record<CollabItem["status"], string> = {
  inProgress: "进行中",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  unknown: "结果未知",
};

export function CollabActivity({ item, turnPending }: { item: CollabItem; turnPending: boolean }) {
  // A restored item or a settled parent turn cannot establish that the wait is live.
  const status =
    item.status === "inProgress" && (!turnPending || item.final) ? "unknown" : item.status;
  return (
    <ToolCard
      kind="collab-activity"
      icon="collab"
      itemId={item.itemId}
      title={toolLabels[item.tool]}
      status={status}
      label={statusLabels[status]}
    >
      <p>协作状态：{statusLabels[status]}</p>
    </ToolCard>
  );
}
