import { Notification } from "@renderer/features/app/components/Notification";
import { useEffect, useRef, useState } from "react";
import type { ArchivedChatList, ChatDirectoryEntry } from "@shared/workspace/workspace";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { subscribeDesktopCatalog } from "@renderer/services/workspaces/desktopCatalog";
import { SettingsIconButton } from "../controls/SettingsIconButton";

export function ArchivedChatsSettings() {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState<ArchivedChatList>();
  const [readError, setReadError] = useState(false);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [attempt, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(
    () =>
      subscribeDesktopCatalog(() => {
        if (!lock.current) reload((n) => n + 1);
      }),
    [],
  );
  useEffect(() => {
    let live = true;
    setCatalog(undefined);
    setReadError(false);
    async function load() {
      const { request } = await getDesktopRpc();
      const result = adding
        ? { rows: await request.listChatDirectory({ discover: false }), unavailableProjects: 0 }
        : await request.listArchivedChats();
      if (live) setCatalog(result);
    }
    void load().catch(() => {
      if (live) setReadError(true);
    });
    return () => {
      live = false;
    };
  }, [adding, attempt]);
  async function change(row: ChatDirectoryEntry) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await (
        await getDesktopRpc()
      ).request.setChatArchived({
        workspacePath: row.workspacePath,
        threadId: row.id,
        archived: adding,
      });
      setActionError("");
      setNotice(`已${adding ? "归档" : "恢复"}「${row.title}」。`);
      reload((n) => n + 1);
    } catch (error) {
      setNotice("");
      setActionError(error instanceof Error ? error.message : "操作失败，请刷新后再试。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const term = query.trim().toLowerCase();
  const matches = catalog?.rows.filter((row) =>
    [row.title, row.projectName, row.workspacePath].some((value) =>
      value.toLowerCase().includes(term),
    ),
  );
  return (
    <section className="settings-center-section">
      <div className="settings-heading-actions">
        <h3>{adding ? "选择要归档的会话" : "归档记录"}</h3>
        <SettingsIconButton
          icon="refresh"
          label="刷新会话列表"
          disabled={busy || (!catalog && !readError)}
          onClick={() => reload((n) => n + 1)}
        />
      </div>
      <div className="settings-center-form-row settings-resource-filter">
        <input
          type="search"
          aria-label="搜索会话或项目"
          placeholder="搜索会话或项目"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
        <button
          type="button"
          className="settings-center-action"
          disabled={busy}
          onClick={() => {
            setAdding(!adding);
            setCatalog(undefined);
            setQuery("");
            setNotice("");
          }}
        >
          {adding ? "返回已归档" : "归档会话…"}
        </button>
      </div>
      {readError ? (
        <Notification type="error">会话列表读取失败，请刷新重试。</Notification>
      ) : !catalog ? (
        <div role="status" aria-label="正在读取会话">
          <LoadingSkeleton scene="settings-list" label="正在读取会话" />
        </div>
      ) : (
        <>
          {catalog.unavailableProjects > 0 && (
            <p role="status">有 {catalog.unavailableProjects} 个项目暂时无法读取。</p>
          )}
          {adding && !term ? (
            <p>输入会话标题或项目名称查找要归档的会话。</p>
          ) : !matches?.length ? (
            <p>{term ? "没有匹配的会话。" : "当前可读取的范围内没有已归档会话。"}</p>
          ) : (
            matches.map((row) => (
              <div
                className="settings-center-form-row"
                key={JSON.stringify([row.workspacePath, row.id])}
              >
                <span>
                  <strong dir="auto">{row.title}</strong>
                  {row.projectName && (
                    <span>
                      {row.projectName} · {row.workspacePath}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  className="settings-center-action"
                  disabled={busy}
                  aria-label={`${adding ? "归档" : "恢复"}：${row.title}`}
                  onClick={() => void change(row)}
                >
                  {adding ? "归档" : "恢复"}
                </button>
              </div>
            ))
          )}
        </>
      )}
      <p role="status">{notice}</p>
      {actionError && (
        <Notification type="error" onClose={() => setActionError("")}>
          {actionError}
        </Notification>
      )}
    </section>
  );
}
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
