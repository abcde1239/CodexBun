import type { ProjectCheckEvidence } from "@codexbun/presentation/checks";
import { groupAdjacent } from "@codexbun/presentation";
import { Component, useId, useRef, type Ref } from "react";
import {
  CommandCard,
  CommandChevron,
  CommandActivityIcon,
  commandPreview,
  commandStatus,
  commandStatusLabels,
  renderFailedCommand,
  type CommandStatus,
} from "./CommandCard";
import { FileChangeCard } from "../review/FileChangeCard";
import { McpActivity } from "./McpActivity";
import { ActivityIcon } from "./ActivityIcon";
import {
  fileActivityStatus,
  mcpActivityStatus,
  type ActivityItem,
  type ActivityRun,
  type CommandItem,
} from "../../utils/timelineItems";

type RunItems = ActivityRun["items"];
type GroupProps = {
  items: RunItems;
  turnPending: boolean;
  motionBlocked?: boolean;
  readCheck?: (item: CommandItem) => ProjectCheckEvidence | undefined;
};
const rowSelector = "details[data-command-id], details[data-file-change-id], details[data-mcp-id]";
const itemKey = (item: ActivityItem) => `${item.kind}:${item.itemId}`;
const rowKey = (row: HTMLDetailsElement) =>
  row.dataset.commandId !== undefined
    ? `command:${row.dataset.commandId}`
    : row.dataset.mcpId !== undefined
      ? `mcpToolCall:${row.dataset.mcpId}`
      : `fileChange:${row.dataset.fileChangeId}`;

function activityStatus(item: ActivityItem, turnPending: boolean): CommandStatus {
  if (item.kind === "command") return commandStatus(item, turnPending);
  const status =
    item.kind === "mcpToolCall"
      ? mcpActivityStatus(item, turnPending)
      : fileActivityStatus(item, turnPending);
  return status === "inProgress" ? "running" : status;
}

function activitySegments({ items, turnPending }: GroupProps): RunItems[] {
  return groupAdjacent(
    items,
    (item) => item.kind === "command" || activityStatus(item, turnPending) !== "failed",
  );
}

type RowSnapshot = {
  row: HTMLDetailsElement;
  visible: boolean;
  open: boolean;
  focus?: "summary" | ".command-activity-transcript";
  regionLabel?: string;
};
type ActivitySnapshot = {
  rows: Map<string, RowSnapshot>;
  openGroupItems: Set<string>;
  focusedGroupItems: string[];
};

// Segment changes can remount disclosures. Command failures can also replace
// the focused output region while keeping the disclosure itself in place.
export class CommandGroup extends Component<GroupProps> {
  private segments = new Map<string, HTMLDetailsElement>();

  getSnapshotBeforeUpdate(previous: GroupProps): ActivitySnapshot | null {
    const { items, turnPending } = this.props;
    if (
      previous.items.length === items.length &&
      items.every((item, index) => {
        const before = previous.items[index];
        return (
          itemKey(before) === itemKey(item) &&
          (activityStatus(before, previous.turnPending) === "failed") ===
            (activityStatus(item, turnPending) === "failed")
        );
      })
    )
      return null;

    const snapshot: ActivitySnapshot = {
      rows: new Map(),
      openGroupItems: new Set(),
      focusedGroupItems: [],
    };
    for (const items of activitySegments(previous)) {
      const group = this.segments.get(itemKey(items[0]));
      if (!group) continue;
      const standalone = group.matches(rowSelector);
      const active = group.ownerDocument.activeElement;
      if (!standalone && group.open)
        for (const item of items) snapshot.openGroupItems.add(itemKey(item));
      if (!standalone && active === group.querySelector(":scope > summary"))
        snapshot.focusedGroupItems = items.map(itemKey);
      const rows = standalone ? [group] : group.querySelectorAll<HTMLDetailsElement>(rowSelector);
      for (const row of rows) {
        snapshot.rows.set(rowKey(row), {
          row,
          visible: standalone || group.open,
          open: row.open,
          regionLabel: row.hasAttribute("data-mcp-id")
            ? (active?.getAttribute("aria-label") ?? undefined)
            : undefined,
          focus: row.contains(active)
            ? active?.matches(".command-activity-transcript")
              ? ".command-activity-transcript"
              : "summary"
            : undefined,
        });
      }
    }
    return snapshot;
  }

  componentDidUpdate(_previous: GroupProps, _state: unknown, snapshot: ActivitySnapshot | null) {
    if (!snapshot) return;
    let groupFocusFallback: HTMLElement | undefined;
    for (const items of activitySegments(this.props)) {
      const group = this.segments.get(itemKey(items[0]));
      const previouslyFocused = items.some((item) =>
        snapshot.focusedGroupItems.includes(itemKey(item)),
      );
      if (!group) continue;
      const standalone = group.matches(rowSelector);
      if (!standalone && items.some((item) => snapshot.openGroupItems.has(itemKey(item))))
        group.open = true;
      if (previouslyFocused)
        groupFocusFallback ??= group.querySelector<HTMLElement>(":scope > summary") ?? undefined;
      const rows = standalone ? [group] : group.querySelectorAll<HTMLDetailsElement>(rowSelector);
      for (const row of rows) {
        const old = snapshot.rows.get(rowKey(row));
        if (!old) continue;
        if (row !== old.row) {
          if (!standalone && old.visible && (old.focus || old.open)) group.open = true;
          row.open = old.open && (!standalone || old.visible);
        }
        if (old.focus && row.ownerDocument.activeElement === row.ownerDocument.body) {
          const target = [...row.querySelectorAll<HTMLElement>(old.focus)].find(
            (node) => !old.regionLabel || node.getAttribute("aria-label") === old.regionLabel,
          );
          (target ?? row.querySelector("summary"))?.focus({ preventScroll: true });
        }
      }
    }
    const fallback = groupFocusFallback;
    if (fallback && fallback.ownerDocument.activeElement === fallback.ownerDocument.body)
      fallback.focus({ preventScroll: true });
  }

  render() {
    return activitySegments(this.props).map((items) => {
      const id = itemKey(items[0]);
      return (
        <ActivitySegment
          key={id}
          items={items}
          turnPending={this.props.turnPending}
          motionBlocked={this.props.motionBlocked}
          readCheck={this.props.readCheck}
          segmentRef={(node) => {
            if (node) this.segments.set(id, node);
            else this.segments.delete(id);
          }}
        />
      );
    });
  }
}

const noteworthy = ["running"] as const;

const commandActivities = {
  read: { running: "正在读取文件", completed: "读取了文件" },
  listFiles: { running: "正在列出文件", completed: "列出了文件" },
  search: { running: "正在搜索", completed: "执行了搜索" },
} as const;

function ActivitySegment({
  items,
  turnPending,
  motionBlocked = false,
  readCheck,
  segmentRef,
}: GroupProps & { segmentRef: Ref<HTMLDetailsElement> }) {
  const first = useRef<HTMLDetailsElement>(null);
  const openedOnce = useRef(false);
  const countId = useId();
  const single = items.length === 1;
  const counts: Partial<Record<CommandStatus, number>> = {};
  const firstItem = items[0];
  const toolGroup = items.some((item) => item.kind !== "command");
  let callingTool = false;
  let runningItem: CommandItem | undefined;
  for (const item of items) {
    const state = activityStatus(item, turnPending);
    counts[state] = (counts[state] ?? 0) + 1;
    if (state === "running" && item.kind === "mcpToolCall") callingTool = true;
    if (state === "running" && item.kind === "command") runningItem = item;
  }
  if (single) {
    if (firstItem.kind === "mcpToolCall")
      return <McpActivity item={firstItem} turnPending={turnPending} detailsRef={segmentRef} />;
    if (firstItem.kind === "fileChange")
      return <FileChangeCard item={firstItem} turnPending={turnPending} detailsRef={segmentRef} />;
    if (counts.failed)
      return renderFailedCommand(firstItem, true, segmentRef, readCheck?.(firstItem));
  }
  const sweep = counts.running && !motionBlocked ? "command-activity-sweep" : undefined;
  const runningSingle = single && runningItem !== undefined;
  const completedSingle = single && firstItem.kind === "command" && counts.completed === 1;
  const activity = runningItem?.activity ?? (completedSingle ? firstItem.activity : undefined);
  const readFiles = completedSingle && activity === "read" ? firstItem.fileSourceLabels : undefined;
  const readFile = readFiles?.[0];
  const readFileCount = readFiles?.length ?? 0;
  const countDescription = single || toolGroup ? undefined : `共 ${items.length} 条命令`;
  const mcpGroup = toolGroup && items.every((item) => item.kind === "mcpToolCall");
  return (
    <details
      ref={segmentRef}
      className="command-activity"
      data-running-single={runningSingle ? "" : undefined}
      data-activity-running={counts.running && !motionBlocked ? "" : undefined}
      data-tool-activity-group={toolGroup ? "" : undefined}
    >
      <summary
        className="command-activity-summary"
        onClick={() => {
          // Only the user's first reveal opens a running singleton. Restoring
          // an already-open segment after a split must not open another Shell.
          if (
            !openedOnce.current &&
            runningSingle &&
            first.current &&
            !first.current.closest<HTMLDetailsElement>(".command-activity")?.open
          )
            first.current.open = true;
          openedOnce.current = true;
        }}
        aria-describedby={countDescription ? countId : undefined}
        title={countDescription}
      >
        {mcpGroup ? (
          <ActivityIcon variant="mcp" />
        ) : toolGroup ? (
          <ActivityIcon variant="wrench" />
        ) : (
          <CommandActivityIcon
            key={activity ? undefined : runningItem?.itemId}
            activity={activity}
          />
        )}
        <span className="command-activity-heading">
          <span className="command-activity-title">
            {callingTool ? (
              <span className={sweep}>调用工具中</span>
            ) : toolGroup ? (
              `${items.length} 项工具活动`
            ) : activity ? (
              <>
                <span className={sweep}>
                  {commandActivities[activity][runningItem ? "running" : "completed"]}
                </span>
                {readFile && (
                  <>
                    {" "}
                    <bdi>{readFile}</bdi>
                    {readFileCount > 1 && ` 等 ${readFileCount} 个文件`}
                  </>
                )}
              </>
            ) : runningItem ? (
              <>
                <span className={sweep}>正在运行</span>{" "}
                <bdi>{commandPreview(runningItem.command)}</bdi>
              </>
            ) : (
              "运行了命令"
            )}
          </span>
          {noteworthy.map((state) => {
            const count = counts[state];
            if (!count || ((runningSingle || callingTool) && state === "running")) return null;
            return (
              <span
                className={
                  state === "running" && !toolGroup ? "chat-sr-only" : "command-activity-state"
                }
                data-state={state}
                key={state}
              >
                <span className={sweep}>{commandStatusLabels[state]}</span>
                {!single && ` ${count}`}
              </span>
            );
          })}
        </span>
        <CommandChevron />
      </summary>
      {countDescription && (
        <span id={countId} hidden>
          {countDescription}
        </span>
      )}
      <div className="command-activity-body">
        {items.map((item, index) => {
          const key = itemKey(item);
          if (item.kind === "mcpToolCall")
            return <McpActivity key={key} item={item} turnPending={turnPending} />;
          if (item.kind === "fileChange")
            return <FileChangeCard key={key} item={item} turnPending={turnPending} />;
          return (
            <CommandCard
              key={key}
              item={item}
              check={readCheck?.(item)}
              turnPending={turnPending}
              showRunningState={!single}
              detailsRef={index === 0 ? first : undefined}
            />
          );
        })}
      </div>
    </details>
  );
}
