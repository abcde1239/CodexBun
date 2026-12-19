import { DeferredOutput } from "./DeferredOutput";
import { FailureShell } from "./CommandFailure";
import type { ProjectCheckEvidence } from "@codexbun/presentation/checks";
import { checkFreshness, checkTitle } from "../../state/threadChecks";
import type { Ref } from "react";
import type { CommandItem } from "../../utils/timelineItems";
import { ActivityIcon } from "./ActivityIcon";
import "./command-activity.css";

import { commandPreview, commandStatus, commandStatusLabels } from "@codexbun/presentation";
export {
  commandPreview,
  commandStatus,
  commandStatusLabels,
  type CommandStatus,
} from "@codexbun/presentation";

export function CommandActivityIcon({ activity }: { activity?: CommandItem["activity"] }) {
  const variant =
    activity && ({ read: "read", listFiles: "list", search: "search" } as const)[activity];
  return <ActivityIcon variant={variant ?? "terminal"} />;
}

export function CommandChevron() {
  return (
    <svg className="command-activity-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="m6 4 4 4-4 4" />
    </svg>
  );
}

// Return a native details root in both layouts: React can retain its user-chosen
// open state and focused summary when a running singleton receives its result.
export function renderFailedCommand(
  item: CommandItem,
  timelineRow = false,
  ref?: Ref<HTMLDetailsElement>,
  check?: ProjectCheckEvidence,
) {
  const preview = item.command && commandPreview(item.command);
  return (
    <details
      ref={ref}
      className={timelineRow ? "command-activity command-activity-item" : "command-activity-item"}
      data-command-id={item.itemId}
      data-command-state="failed"
    >
      <summary className="command-activity-preview">
        <CommandActivityIcon activity={item.activity} />
        <span className="command-activity-preview-text" dir="auto">
          {preview || "命令"}
        </span>
        <CommandChevron />
      </summary>
      <FailureShell item={item} preview={preview} check={check && <CommandCheck check={check} />} />
    </details>
  );
}

function CommandCheck({ check }: { check: ProjectCheckEvidence }) {
  const counts = check.counts;
  return (
    <div className="command-check-result">
      <div>
        项目检查：<bdi>{checkTitle(check)}</bdi>
      </div>
      <div>{checkFreshness(check)}</div>
      {counts && (
        <div>
          通过 {counts.passed} · 失败 {counts.failed} · 跳过 {counts.skipped}
        </div>
      )}
      {check.scope && (
        <div>
          声明范围：<bdi>{check.scope.join("、")}</bdi>
        </div>
      )}
    </div>
  );
}

export function CommandCard({
  item,
  check,
  turnPending,
  showRunningState = true,
  detailsRef,
}: {
  item: CommandItem;
  check?: ProjectCheckEvidence;
  turnPending: boolean;
  showRunningState?: boolean;
  detailsRef?: Ref<HTMLDetailsElement>;
}) {
  const status = commandStatus(item, turnPending);
  if (status === "failed") return renderFailedCommand(item, false, detailsRef, check);
  const label = commandStatusLabels[status];
  const result = status === "completed" && item.exitCode === 0 ? "成功" : label;
  return (
    <details
      data-command-id={item.itemId}
      ref={detailsRef}
      className="command-activity-item"
      data-command-state={status}
    >
      <summary className="command-activity-preview">
        <CommandActivityIcon activity={item.activity} />
        <span className="command-activity-preview-text" dir="auto">
          {commandPreview(item.command)}
        </span>
        {status === "running" && showRunningState && (
          <span className="chat-sr-only" data-state={status}>
            {label}
          </span>
        )}
        <CommandChevron />
      </summary>
      <div className="command-activity-detail">
        <div className="command-activity-shell-title">Shell</div>
        <div
          className="command-activity-transcript"
          role="region"
          aria-label="Shell 命令与输出"
          tabIndex={0}
        >
          {item.command && (
            <code className="command-activity-line">
              <span aria-hidden="true">$ </span>
              <bdi>{item.command}</bdi>
            </code>
          )}
          {item.deferredOutput ? (
            <DeferredOutput
              key={item.deferredOutput.ticket}
              source={item.deferredOutput}
              label="命令输出"
            />
          ) : item.output ? (
            <pre aria-label="命令输出">{item.output}</pre>
          ) : (
            <p>暂无输出</p>
          )}
        </div>
        {status === "notStarted" && (
          <p>
            Windows 沙箱配置服务不可用，命令未执行。请先检查 Codex 的 Windows 沙箱设置，再重试。
          </p>
        )}
        {check && <CommandCheck check={check} />}
        <div className="command-activity-footer">
          <dl>
            <dt>工作目录</dt>
            <dd dir="auto">{item.cwd || "未知"}</dd>
            <dt>{status === "notStarted" ? "引擎返回码" : "退出码"}</dt>
            <dd>{item.exitCode ?? (status === "running" ? "等待结果" : "未提供")}</dd>
          </dl>
          <span
            className={status === "running" ? "chat-sr-only" : "command-activity-state"}
            data-state={status}
          >
            {result}
          </span>
        </div>
      </div>
    </details>
  );
}
