import type { SearchItem } from "../../utils/turnActivity";
import { CommandActivityIcon, CommandChevron } from "./CommandCard";
import { ToolCard, ToolOutput } from "./ToolCard";

export function WebSearchGroup({
  items,
  motionBlocked,
}: {
  items: SearchItem[];
  motionBlocked: boolean;
}) {
  const running = items.some((item) => item.status === "inProgress");
  const animate = running && !motionBlocked;
  return (
    <details className="command-activity" data-activity-running={animate ? "" : undefined}>
      <summary className="command-activity-summary">
        <CommandActivityIcon activity="search" />
        <span className="command-activity-heading">
          <span className="command-activity-title">
            <span className={animate ? "command-activity-sweep" : undefined}>
              {running ? "正在搜索网页" : "搜索了网页"}
            </span>
            {items.length > 1 && ` · ${items.length} 次`}
          </span>
        </span>
        <CommandChevron />
      </summary>
      <div className="command-activity-body">
        {items.map((item) => (
          <ToolCard
            key={item.itemId}
            kind="tool-activity"
            icon="search"
            itemId={item.itemId}
            title={item.text.split("\n", 1)[0] || item.title}
            status={item.status}
            label="进行中"
          >
            <ToolOutput
              label={item.title}
              text={
                item.text || (item.status === "inProgress" ? "正在搜索网页…" : "未记录搜索内容。")
              }
            />
          </ToolCard>
        ))}
      </div>
    </details>
  );
}
