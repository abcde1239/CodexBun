import { useNotification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import {
  maxChatBodyQuery,
  type ChatBodyHit,
  type ChatBodySearchPage,
  type ChatBodySearchRequest,
} from "@shared/conversation/chatBodySearch.ts";

type Page = NonNullable<ChatBodySearchPage>;

async function search(request: ChatBodySearchRequest) {
  const rpc = await getDesktopRpc();
  return rpc.request.searchChatBodies(request, { maxRequestTime: 10_000 });
}

export function SidebarBodySearch({
  query,
  locked,
  projectLocked,
  currentPath,
  onOpen,
}: {
  query: string;
  locked: boolean;
  projectLocked: boolean;
  currentPath?: string;
  onOpen: (hit: ChatBodyHit) => Promise<boolean>;
}) {
  const [result, setResult] = useState<Page>();
  const [notice, notify] = useNotification();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const session = useRef<{ id: string; busy: boolean } | undefined>(undefined);
  useEffect(() => {
    setResult(undefined);
    setStatus("");
    notify();
    setBusy(false);
    if (!query || query.length > maxChatBodyQuery) return;
    const run = { id: crypto.randomUUID(), busy: true };
    session.current = run;
    const timer = window.setTimeout(() => {
      setBusy(true);
      void search({ kind: "start", id: run.id, query })
        .then((page) => {
          if (session.current !== run) return;
          if (page) setResult(page);
          else setStatus("搜索已结束，请重新输入关键词。");
        })
        .catch(() => {
          if (session.current === run) notify("无法读取会话正文，请重试。");
        })
        .finally(() => {
          run.busy = false;
          if (session.current === run) setBusy(false);
        });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      session.current = undefined;
      void search({ kind: "cancel", id: run.id }).catch(() => {});
    };
  }, [query, notify]);

  async function more() {
    const run = session.current;
    if (!run || run.busy) return;
    run.busy = true;
    setBusy(true);
    setStatus("");
    notify();
    try {
      const page = await search({ kind: "next", id: run.id });
      if (session.current !== run) return;
      if (!page) {
        setStatus("搜索已结束，请重新输入关键词。");
        setResult((old) => old && { ...old, more: false });
        return;
      }
      setResult((old) => ({ ...page, hits: [...(old?.hits ?? []), ...page.hits] }));
    } catch {
      if (session.current === run) notify("无法继续搜索，请重试。");
    } finally {
      run.busy = false;
      if (session.current === run) setBusy(false);
    }
  }

  async function open(hit: ChatBodyHit) {
    const run = session.current;
    if (opening || !run) return;
    setOpening(true);
    setStatus("");
    notify();
    try {
      if (!(await onOpen(hit)) && session.current === run)
        notify("无法打开此会话，或当前编辑尚未结束。");
    } catch {
      if (session.current === run) notify("无法打开此会话，请重试。");
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      {notice}
      <p role="status" aria-atomic="true">
        {status ||
          (busy
            ? "正在搜索会话正文…"
            : result
              ? result.hits.length
                ? `已找到 ${result.hits.length} 个匹配回合`
                : result.more || result.partial.length
                  ? "已读取的范围内暂无匹配"
                  : "没有匹配回合"
              : "")}
      </p>
      {result?.partial.includes("limit") && <p>已达到扫描或结果上限，部分历史未搜索。</p>}
      {result?.partial.includes("unavailable") && <p>部分会话或历史页不可用。</p>}
      {result?.partial.includes("timeout") && <p>读取超时，结果只覆盖已读取的历史。</p>}
      {result?.hits.map((hit) => (
        <button
          type="button"
          key={JSON.stringify([hit.workspacePath, hit.threadId, hit.turnId])}
          className="sidebar-body-hit"
          disabled={opening || locked || (projectLocked && hit.workspacePath !== currentPath)}
          onClick={() => void open(hit)}
        >
          <span dir="auto">
            {hit.title || "未命名会话"} · {hit.projectName}
          </span>
          <small dir="auto">
            {hit.snippet.before}
            <mark>{hit.snippet.match}</mark>
            {hit.snippet.after}
          </small>
        </button>
      ))}
      {result?.more && (
        <button type="button" disabled={busy || opening} onClick={() => void more()}>
          继续搜索更早的记录
        </button>
      )}
    </>
  );
}
