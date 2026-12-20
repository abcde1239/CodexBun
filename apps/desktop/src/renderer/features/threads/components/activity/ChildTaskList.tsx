import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { getChildTasks, stopChildTask } from "@renderer/services/conversations/childThreadStatus";
import {
  childTaskBatchSize,
  childTaskReviewBatches,
  type ChildTask,
  type ChildTasksSnapshot,
} from "@shared/conversation/childThreadStatus";
import { createRequestId } from "@renderer/services/conversations/requestId";
import { ToolIcon } from "@renderer/features/projectTools/components/ToolIcon";
import { AgentAvatar } from "./AgentAvatar";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { ChildThreadRows } from "./ChildThreadRows";
import { threadSummary as messages } from "../../locale";

const labels: Record<ChildTask["state"], string> = {
  running: "运行中或等待中",
  completed: "本轮已完成",
  failed: "本轮失败",
  interrupted: "本轮已中断",
  unknown: "状态未知",
};

type Props = ComponentProps<typeof ChildThreadRows> & {
  workspacePath: string;
  parentThreadId: string;
  visible: boolean;
  parentRunning?: boolean;
  activityKey?: string;
  external?: { count: number; content: ReactNode };
};

const reviewLimit = childTaskBatchSize * childTaskReviewBatches;
const pollIntervalMs = 8_000;
const failureRetryLimit = 3;

export function ChildTaskList(props: Props) {
  const { workspacePath, parentThreadId } = props;
  // A→B→A is a new observation even if the old A and new A have the same IDs.
  return <ChildTaskRows key={JSON.stringify([workspacePath, parentThreadId])} {...props} />;
}

function ChildTaskRows({
  ids,
  workspacePath,
  parentThreadId,
  visible,
  parentRunning,
  activityKey,
  external,
  ...rows
}: Props) {
  // Streaming parent output can reconstruct the ID array without changing its contents.
  const key = ids.join(",");
  const enabled = visible && ids.length > 0 && Boolean(rows.onOpen);
  const [revision, refresh] = useState(0);
  const scope = JSON.stringify([key, activityKey, parentRunning, revision]);
  const [observed, setObserved] = useState<{ scope: string; snapshot: ChildTasksSnapshot }>();
  const snapshot = enabled && observed?.scope === scope ? observed.snapshot : undefined;
  const requested =
    rows.restoreFocus && ids.includes(rows.restoreFocus) ? rows.restoreFocus : undefined;
  const [expanded, setExpanded] = useState(Boolean(requested));
  useLayoutEffect(() => {
    if (requested) setExpanded(true);
  }, [requested]);
  const listId = useId();
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState("");
  const operation = useRef<object>(undefined);
  useLayoutEffect(() => {
    if (!enabled) {
      setObserved(undefined);
      setStopping(false);
      setNotice("");
    }
    return () => {
      operation.current = undefined;
    };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const children = key.split(",").filter(Boolean);
    if (!children.length) return;
    let current = true,
      reading = false,
      failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function poll() {
      if (!document.hidden) timer = setTimeout(read, pollIntervalMs);
    }
    function unavailable() {
      setObserved({ scope, snapshot: { live: false, tasks: [] } });
      if (failures++ < failureRetryLimit) poll();
    }
    async function read() {
      if (!current || reading || document.hidden) return;
      clearTimeout(timer);
      reading = true;
      try {
        const result: ChildTask[] = [];
        const overlaps: NonNullable<ChildTasksSnapshot["overlaps"]> = [];
        let live = false;
        let generation: string | undefined;
        const count = Math.min(
          Math.ceil(children.length / childTaskBatchSize),
          childTaskReviewBatches,
        );
        const reviewId = count > 1 ? createRequestId() : undefined;
        for (let offset = 0; offset < children.length; offset += childTaskBatchSize) {
          const index = offset / childTaskBatchSize;
          const part = await getChildTasks({
            workspacePath,
            parentThreadId,
            childIds: children.slice(offset, offset + childTaskBatchSize),
            ...(reviewId && index < count && { review: { id: reviewId, index, count } }),
          });
          if (!current || document.hidden) return;
          if (index === 0) generation = part.generation;
          // Overflow is outside the overlap review and needs a generation to prove continuity.
          // A closing review batch must still confirm the review; [] is valid, undefined is not.
          if (
            part.generation !== generation ||
            (children.length > reviewLimit && !generation) ||
            (reviewId && index === count - 1 && part.overlaps === undefined)
          ) {
            unavailable();
            return;
          }
          result.push(...part.tasks);
          if (part.overlaps && (!reviewId || index >= count - 1)) overlaps.push(...part.overlaps);
          live ||= part.live;
        }
        failures = 0;
        setObserved({ scope, snapshot: { live, tasks: result, overlaps } });
        if (live && (parentRunning || result.some((task) => task.state === "running"))) poll();
      } catch {
        if (current) unavailable();
      } finally {
        reading = false;
      }
    }
    function onVisibilityChange() {
      clearTimeout(timer);
      if (document.hidden) return;
      failures = 0;
      void read();
    }
    void read();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, key, workspacePath, parentThreadId, parentRunning, scope]);

  const tasks = new Map(snapshot?.tasks.map((task) => [task.id, task]));
  const overlaps = new Map(snapshot?.overlaps?.map(({ childId, paths }) => [childId, paths]));
  const active = new Map(
    ids.flatMap((id) => {
      const task = tasks.get(id);
      return task?.state === "running" && task.activeTurnId ? [[id, task] as const] : [];
    }),
  );
  const currentActive = useRef(active);
  useLayoutEffect(() => {
    currentActive.current = active;
  });
  const completed = ids.filter((id) => tasks.get(id)?.state === "completed").length;
  const running = ids.filter((id) => tasks.get(id)?.state === "running").length;
  const counts = [completed ? `${completed} 完成` : "", running ? `${running} 运行中` : ""]
    .filter(Boolean)
    .join(" · ");
  const total = ids.length + (external?.count ?? 0);
  async function stop(targets: ChildTask[]) {
    if (operation.current || !targets.length) return;
    const token = {};
    operation.current = token;
    setStopping(true);
    setNotice("");
    let accepted = 0;
    for (const task of targets) {
      if (operation.current !== token) return;
      if (currentActive.current.get(task.id)?.activeTurnId !== task.activeTurnId) continue;
      try {
        if (
          task.activeTurnId &&
          (await stopChildTask({
            workspacePath,
            parentThreadId,
            childThreadId: task.id,
            expectedTurnId: task.activeTurnId,
          }))
        )
          accepted++;
      } catch {
        /* A disconnected or changed route cannot confirm the request. */
      }
    }
    if (operation.current !== token) return;
    operation.current = undefined;
    setStopping(false);
    setNotice(
      accepted === targets.length
        ? "引擎已确认停止请求。"
        : `已确认 ${accepted}/${targets.length} 个停止请求，请核对最新状态。`,
    );
    refresh((n) => n + 1);
  }
  return (
    <>
      <h2>
        <button
          type="button"
          className="thread-summary-repo thread-summary-agent-overview"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((open) => !open)}
        >
          <span>
            {messages.subagents} · {total}
          </span>
          <ToolIcon name="forward" className="summary-icon thread-summary-agent-chevron" />
          {counts && <span className="thread-summary-child-meta">{counts}</span>}
        </button>
      </h2>
      <div id={listId} hidden={!expanded}>
        {expanded && ids.length > 0 && (
          <>
            <div className="thread-summary-agent-stack" aria-hidden="true">
              {ids.slice(0, 4).map((id) => (
                <AgentAvatar key={id} id={id} />
              ))}
            </div>
            <ChildThreadRows
              {...rows}
              ids={ids}
              trailing={
                rows.onOpen
                  ? (id) => {
                      const task = tasks.get(id);
                      return task ? labels[task.state] : snapshot ? "状态未知" : "";
                    }
                  : undefined
              }
              names={
                new Map(
                  (snapshot?.tasks ?? []).map((task) => [
                    task.id,
                    task.name || task.task || task.preview || "",
                  ]),
                )
              }
              details={(id) => {
                if (!rows.onOpen) return null;
                if (!snapshot) return <LoadingSkeleton scene="control" label="正在读取子任务" />;
                const task = tasks.get(id);
                const paths = overlaps.get(id);
                return (
                  <>
                    {(task?.task || task?.preview) && (
                      <p className="thread-summary-task" dir="auto">
                        {task.task ? "委派的任务" : "会话预览"} · {task.task ?? task.preview}
                      </p>
                    )}
                    {task?.result && (
                      <p className="thread-summary-task" dir="auto">
                        子线程最新结果 · {task.result.text}
                        {task.result.truncated ? "…" : ""}
                      </p>
                    )}
                    {task?.effects && (
                      <p className="thread-summary-task">
                        {task.effects.coverage === "unavailable"
                          ? "无法核对影响"
                          : `已记录 ${task.effects.files} 个文件 · ${task.effects.tools} 次工具执行${task.effects.coverage === "partial" ? " · 记录不完整" : ""}`}
                      </p>
                    )}
                    {paths !== undefined && (
                      <p className="thread-summary-task">
                        线程历史中发现 {paths} 处同路径写入 · 请核对
                      </p>
                    )}
                    <div className="thread-summary-child-status">
                      {task && active.has(id) && (
                        <button
                          type="button"
                          className="thread-summary-repo thread-summary-child-check-button"
                          disabled={stopping}
                          onClick={() => void stop([task])}
                        >
                          停止本轮
                        </button>
                      )}
                    </div>
                  </>
                );
              }}
            />
          </>
        )}
        {expanded && external?.content}
        {expanded && snapshot && ids.length > reviewLimit && (
          <p className="thread-summary-task">仅在前 {reviewLimit} 个子任务间合并核对同路径写入。</p>
        )}
        {expanded && active.size > 1 && (
          <button
            type="button"
            className="thread-summary-repo"
            disabled={stopping}
            onClick={() => void stop([...active.values()])}
          >
            停止全部活动子任务（{active.size}）
          </button>
        )}
        {expanded && notice && <p role="status">{notice}</p>}
      </div>
    </>
  );
}
