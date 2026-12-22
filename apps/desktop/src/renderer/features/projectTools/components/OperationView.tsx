import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useState } from "react";
import type { Operation } from "@shared/settings/programming";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
export function OperationView({
  workspacePath,
  initial,
  settled,
}: {
  workspacePath: string;
  initial: Operation;
  settled?: (result: Operation) => void;
}) {
  const [operation, setOperation] = useState(initial),
    [error, setError] = useState(""),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (operation.status !== "running") return;
    let live = true;
    const timeout = setTimeout(async () => {
      try {
        const value = await (
          await getDesktopRpc()
        ).request.getProjectOperation({ workspacePath, id: initial.id });
        if (live) {
          setOperation(value);
          setError("");
          if (value.status !== "running") settled?.(value);
        }
      } catch {
        if (live) setError("无法读取操作状态，请保持当前项目并刷新。");
      }
    }, 500);
    return () => {
      live = false;
      clearTimeout(timeout);
    };
  }, [workspacePath, initial.id, operation, settled, attempt]);
  return (
    <section className="programming-operation" aria-label="操作结果">
      <p role="status">
        {
          {
            running: "正在运行",
            completed: "已完成",
            failed: "失败，请核对结果",
            cancelled: "已取消，请核对部分结果",
          }[operation.status]
        }
        {operation.exitCode !== null ? ` · 退出码 ${operation.exitCode}` : ""}
      </p>
      {operation.status === "running" && (
        <button
          type="button"
          onClick={() =>
            void getDesktopRpc()
              .then((rpc) => rpc.request.cancelProjectOperation({ workspacePath, id: initial.id }))
              .catch(() => setError("取消失败，请核对进程状态。"))
          }
        >
          停止操作
        </button>
      )}
      {error && (
        <>
          <Notification type="error">{error}</Notification>
          <button type="button" onClick={() => setAttempt((v) => v + 1)}>
            重新读取状态
          </button>
        </>
      )}
      <pre tabIndex={0}>{operation.output || "等待输出…"}</pre>
      {operation.truncated && <p>输出已截断。</p>}
    </section>
  );
}
