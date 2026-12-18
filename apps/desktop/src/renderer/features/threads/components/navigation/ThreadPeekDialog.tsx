import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AssistantReply } from "@renderer/features/messages/components/AssistantReply";
import { peekWorkspaceThread } from "@renderer/services/conversations/conversation";
import type { InterruptTurn } from "@shared/conversation/conversation";
import type {
  ThreadPeekRequest,
  ThreadPeekResponse,
  WorkspaceThreads,
} from "@shared/workspace/workspace";

type PeekJob = Exclude<ThreadPeekRequest, { kind: "cancel" }>;

export function ThreadPeekDialog({
  owner,
  createId,
  onReturn,
}: {
  owner: InterruptTurn;
  createId: () => string;
  onReturn: () => void;
}) {
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [job, setJob] = useState<PeekJob>(() => ({ kind: "list", owner, peekId: createId() }));
  const [rows, setRows] = useState<WorkspaceThreads["threads"]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [result, setResult] = useState<ThreadPeekResponse | { kind: "error" } | null>(null);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => element.close();
  }, []);

  useEffect(() => {
    let live = true;
    let inFlight = false;
    // A setup immediately cleaned up by React must not open a transport.
    void Promise.resolve().then(async () => {
      if (!live) return;
      inFlight = true;
      try {
        const response = await peekWorkspaceThread(job);
        if (!live) return;
        if (response.kind !== job.kind) throw new Error("会话预览响应不匹配。");
        if (response.kind === "list") setRows(response.threads);
        setResult(response);
      } catch {
        if (live) setResult({ kind: "error" });
      } finally {
        inFlight = false;
      }
    });
    return () => {
      live = false;
      if (inFlight) {
        void peekWorkspaceThread({ kind: "cancel", owner: job.owner, peekId: job.peekId }).catch(
          () => {},
        );
      }
    };
  }, [job]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        onReturn();
      }}
      style={{
        inlineSize: "48rem",
        maxInlineSize: "calc(100% - 2rem)",
        maxBlockSize: "calc(100% - 2rem)",
        boxSizing: "border-box",
        overflow: "auto",
        color: "CanvasText",
        background: "Canvas",
      }}
    >
      <h2 id={headingId} ref={heading} tabIndex={-1}>
        会话预览（只读）
      </h2>
      <p>预览不会切换当前对话。你不能在这里发送或引导回复。</p>
      <button type="button" onClick={onReturn}>
        返回当前对话
      </button>
      {rows.length > 0 && (
        <p>
          <label>
            同项目会话{" "}
            <select
              value={selectedId}
              onChange={(event) => setSelectedId(event.currentTarget.value)}
            >
              <option value="">选择会话</option>
              {rows.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.title}
                </option>
              ))}
            </select>
          </label>{" "}
          <button
            type="button"
            disabled={!selectedId || result === null}
            onClick={() => {
              setResult(null);
              setJob({ kind: "read", owner, peekId: createId(), threadId: selectedId });
            }}
          >
            读取预览
          </button>
        </p>
      )}
      {result === null && (
        <LoadingSkeleton
          scene={job.kind === "list" ? "threads" : "document"}
          label={job.kind === "list" ? "正在查找同项目会话" : "正在读取预览"}
        />
      )}
      {result?.kind === "error" && <p role="alert">无法读取预览，当前对话不受影响。</p>}
      {result?.kind === "list" && rows.length === 0 && (
        <p role="status">此项目没有其他可预览的会话。</p>
      )}
      {result?.kind === "read" && job.kind === "read" && job.threadId === selectedId && (
        <section aria-label="只读对话记录">
          {!result.turns.length && <p role="status">没有可预览的对话记录。</p>}
          {result.turns.map((turn) => (
            <article key={turn.turnId} className="chat-turn">
              <h3 className="chat-sr-only">你</h3>
              <p className="chat-prompt" dir="auto">
                {turn.prompt}
                {Boolean(turn.imageCount) && (
                  <span className="chat-image-count">已附 {turn.imageCount} 张图片</span>
                )}
              </p>
              <h3 className="chat-sr-only">Codex</h3>
              {turn.replies.map((reply) => (
                <AssistantReply
                  key={reply.id}
                  text={reply.text}
                  workspacePath={owner.workspacePath}
                />
              ))}
            </article>
          ))}
        </section>
      )}
    </dialog>
  );
}
