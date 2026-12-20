import type { ComputerStepOutcome } from "@shared/computer/computerStepOutcome";
import type { ComponentProps } from "react";
import { ActivityIcon } from "./ActivityIcon";
import type { ComputerStepItem } from "../../utils/turnActivity";
import { CommandChevron } from "./CommandCard";
import { ToolDetail } from "./ToolDetail";

const outcomeLabels: Record<ComputerStepOutcome, string> = {
  notFound: "未找到目标",
  needsConnection: "需连接日常 Chrome",
  declined: "未获授权",
  authorizationExpired: "授权已失效",
  interrupted: "已中止",
  paused: "浏览器操作曾暂停",
  previouslyPaused: "浏览器操作曾暂停",
  sessionExpired: "浏览器会话已过期",
  nativeRefused: "原生操作未执行",
  nativeUnverified: "原生操作未核实",
  nativeReadbackFailed: "复核读取失败",
  nativeUnverifiedReadbackFailed: "复核读取失败，原生操作未核实",
  browserInterrupted: "浏览器操作中断，结果未核实",
  browserFailed: "浏览器操作失败",
  unverified: "浏览器操作未确认",
};

function isFailedOutcome(outcome: ComputerStepOutcome) {
  return (
    outcome === "browserFailed" ||
    outcome === "sessionExpired" ||
    outcome === "nativeRefused" ||
    outcome === "nativeReadbackFailed" ||
    outcome === "nativeUnverifiedReadbackFailed"
  );
}

export function ComputerStepGroup({
  items,
  turnPending,
  latestComputerStepId,
  motionBlocked,
  owner,
}: {
  items: ComputerStepItem[];
  turnPending: boolean;
  latestComputerStepId?: string;
  motionBlocked: boolean;
  owner?: ComponentProps<typeof ToolDetail>["owner"];
}) {
  const counts = { inProgress: 0, completed: 0, failed: 0, unknown: 0 };
  const readbacks = new Map<string, "inProgress" | "failed" | "unknown">();
  let hasUnverified = false;
  for (const item of items) {
    const status =
      item.status === "inProgress" && (!turnPending || item.final) ? "unknown" : item.status;
    if (
      item.computerReadback &&
      hasUnverified &&
      (status === "inProgress" || status === "failed" || status === "unknown")
    ) {
      readbacks.set(item.itemId, status);
    }
    if (item.computerOutcome && status !== "inProgress") {
      hasUnverified ||=
        item.computerOutcome === "unverified" ||
        item.computerOutcome === "nativeUnverified" ||
        item.computerOutcome === "nativeUnverifiedReadbackFailed" ||
        item.computerOutcome === "browserInterrupted";
    } else counts[status]++;
  }
  const lastStep = items.at(-1);
  const currentPause =
    turnPending &&
    lastStep?.itemId === latestComputerStepId &&
    lastStep?.status === "completed" &&
    lastStep.computerOutcome === "paused";
  const pauseLabel = "浏览器已暂停，等待处理对话框";
  const label = (outcome: ComputerStepOutcome, activePause: boolean) =>
    outcome === "paused" && activePause ? pauseLabel : outcomeLabels[outcome];
  const animate = counts.inProgress > 0 && !motionBlocked;
  const readbackLabels = {
    inProgress: "正在复核当前状态",
    failed: "复核读取失败",
    unknown: "复核结果未知",
  };
  const latestReadback = lastStep && readbacks.get(lastStep.itemId);
  const title = counts.inProgress
    ? latestReadback === "inProgress"
      ? readbackLabels.inProgress
      : "正在操作电脑"
    : currentPause
      ? pauseLabel
      : counts.completed === items.length
        ? "电脑步骤已完成"
        : "电脑操作";
  return (
    <details
      className="command-activity computer-step-group"
      data-activity-running={animate ? "" : undefined}
    >
      <summary className="command-activity-summary">
        <ActivityIcon variant="computer" />
        <span className="command-activity-heading">
          <span className="command-activity-title">
            <span className={animate ? "command-activity-sweep" : undefined}>{title}</span> ·{" "}
            {items.length} 步
          </span>
        </span>
        <CommandChevron />
      </summary>
      <div className="command-activity-body">
        {items.map((item, index) => {
          const title = `第 ${index + 1} 步`;
          const computerOutcome = item.computerOutcome;
          const readback = readbacks.get(item.itemId);
          const outcome = computerOutcome
            ? {
                label: label(computerOutcome, currentPause && item.itemId === latestComputerStepId),
                status: isFailedOutcome(computerOutcome)
                  ? ("failed" as const)
                  : ("unknown" as const),
              }
            : readback && readback !== "inProgress"
              ? {
                  label: readbackLabels[readback],
                  status: readback,
                }
              : undefined;
          return (
            <ToolDetail
              key={item.itemId}
              item={{ ...item, title }}
              pending={turnPending && !item.final}
              owner={owner}
              outcome={outcome}
            />
          );
        })}
      </div>
    </details>
  );
}
