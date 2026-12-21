import { Notification } from "@renderer/features/app/components/Notification";
import { useState, type ReactNode } from "react";
import type { CommandItem } from "../../utils/timelineItems";

function CopyOutput({ output }: { output: string }) {
  const [notice, setNotice] = useState<"copied" | "failed">();
  if (!output || typeof globalThis.navigator?.clipboard?.writeText !== "function") return null;
  return (
    <>
      <button
        className="command-failure-copy"
        type="button"
        title="复制命令输出"
        aria-label="复制命令输出"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(output);
            setNotice("copied");
          } catch {
            setNotice("failed");
          }
        }}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M6 4V3a1.5 1.5 0 0 1 1.5-1.5h5A1.5 1.5 0 0 1 14 3v5A1.5 1.5 0 0 1 12.5 9.5H12" />
          <rect x="2" y="5" width="8.5" height="9" rx="1.5" />
        </svg>
      </button>
      <span role="status" className="command-copy-notice">
        {notice === "copied" && "已复制输出"}
      </span>
      {notice === "failed" && (
        <Notification type="error" onClose={() => setNotice(undefined)}>
          复制失败，请手动选择输出并复制。
        </Notification>
      )}
    </>
  );
}

export function FailureShell({
  item,
  preview,
  check,
}: {
  item: CommandItem;
  preview: string;
  check?: ReactNode;
}) {
  return (
    <div className="command-activity-detail command-failure-shell">
      <div className="command-activity-shell-title">Shell</div>
      {item.command && (
        <code className="command-activity-line" title={item.command}>
          <span aria-hidden="true">$ </span>
          <bdi>{preview}</bdi>
        </code>
      )}
      <div className="command-failure-output">
        {item.output ? (
          <div
            className="command-activity-transcript"
            role="region"
            aria-label="命令输出"
            tabIndex={0}
          >
            <pre>{item.output}</pre>
          </div>
        ) : (
          <p>暂无输出</p>
        )}
        <CopyOutput output={item.output} />
      </div>
      {check}
      <div className="command-failure-footer">
        <span className="command-activity-state">执行失败</span>
        {item.cwd && (
          <span className="command-failure-cwd" title={item.cwd}>
            工作目录 <bdi>{item.cwd}</bdi>
          </span>
        )}
        <dl className="command-failure-exit">
          <dt>退出码</dt>
          <dd>{item.exitCode ?? "未提供"}</dd>
        </dl>
      </div>
    </div>
  );
}
