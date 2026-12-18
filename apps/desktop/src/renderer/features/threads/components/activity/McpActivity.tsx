import { DeferredOutput } from "./DeferredOutput";
import type { Ref } from "react";
import { mcpActivityStatus, type McpItem } from "../../utils/timelineItems";
import { ToolCard, ToolOutput } from "./ToolCard";
import { McpResource } from "./McpResource";

const labels = {
  inProgress: "调用工具中",
  completed: "已完成",
  failed: "失败",
  unknown: "状态未知",
};

export function McpActivity({
  item,
  turnPending,
  detailsRef,
  title,
  outcomeLabel,
}: {
  outcomeLabel?: string;
  item: McpItem;
  turnPending: boolean;
  detailsRef?: Ref<HTMLDetailsElement>;
  title?: string;
}) {
  const status = mcpActivityStatus(item, turnPending);
  const detail = item.detail;
  const fields = Object.entries(detail ?? {}).filter(
    ([key, value]) =>
      value && !(status === "failed" && key === "result" && value.trim() === "null"),
  );
  // REPL calls carry code in their arguments. Prefer the short action title in the timeline.
  let actionTitle: string | undefined;
  if (item.tool === "js" && ["node_repl", "cua_repl"].includes(item.server) && detail?.arguments) {
    try {
      const title: unknown = JSON.parse(detail.arguments)?.title;
      if (typeof title === "string" && title.trim()) actionTitle = title.trim().slice(0, 160);
    } catch {
      // Truncated tool payloads retain the server/tool label.
    }
  }
  return (
    <ToolCard
      kind="mcp-activity"
      itemId={item.itemId}
      detailsRef={detailsRef}
      title={title ?? actionTitle ?? `${item.server} / ${item.tool}`}
      status={outcomeLabel ? "unknown" : status}
      label={outcomeLabel ?? labels[status]}
    >
      {!item.deferredOutput && !fields.length && !item.resources?.length && <p>暂无详细输出。</p>}
      {fields.map(([key, value]) => (
        <ToolOutput
          key={key}
          label={key === "arguments" ? "参数" : key === "error" ? "错误" : "结果"}
          text={value}
        />
      ))}
      {item.deferredOutput && (
        <DeferredOutput
          key={item.deferredOutput.ticket}
          source={item.deferredOutput}
          label="结果"
        />
      )}
      {item.resources?.map((resource, index) => (
        <McpResource
          key={`${index}:${resource.uri}`}
          itemId={item.itemId}
          index={index}
          name={resource.name}
          app={resource.app}
        />
      ))}
    </ToolCard>
  );
}
