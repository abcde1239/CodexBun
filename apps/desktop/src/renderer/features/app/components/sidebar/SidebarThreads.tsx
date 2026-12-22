import { Notification } from "@renderer/features/app/components/Notification";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceThreads } from "@shared/workspace/workspace.ts";
import type { SidebarThreadPreview } from "@renderer/features/workspaces/hooks/useWorkspaceThreads";

import { DeferQuickArchive, ThreadActionsLocked } from "../menus/SidebarThreadMenu";
import { SidebarThreadActions } from "../menus/SidebarThreadActions";
import { pinKey, type SidebarPins } from "../../hooks/useSidebarPins";

type RetryProps = { error: string; locked: boolean; onRetry: () => void };
export function SidebarRetry({ error, locked, onRetry }: RetryProps) {
  return (
    <div className="sidebar-notice">
      <Notification type="error">{error}</Notification>
      <button className="sidebar-action" type="button" onClick={onRetry} disabled={locked}>
        重试
      </button>
    </div>
  );
}

type ListProps = RetryProps & {
  path: string;
  pins: SidebarPins;
  catalog: WorkspaceThreads | null;
  preview?: SidebarThreadPreview | null;
  active?: boolean;
  actionsLocked?: boolean;
  openingId?: string;
  currentId?: string | null;
  onSelect: (id: string) => void;
};
export function SidebarThreads({
  catalog,
  preview,
  active,
  actionsLocked,
  currentId,
  openingId,
  onSelect,
  path,
  pins,
  ...retry
}: ListProps) {
  const list = useRef<HTMLDivElement>(null);
  const [edited, setEdited] = useState<{ source: WorkspaceThreads; result: WorkspaceThreads }>();
  // Use the mutation response until the owning navigation read supplies a new catalog.
  // The response is never used to change the selected conversation or reload its history.
  const display = edited && edited.source === catalog ? edited.result : catalog;
  const events = useRef({ onSelect, onRetry: retry.onRetry, catalog });
  useLayoutEffect(() => {
    events.current = { onSelect, onRetry: retry.onRetry, catalog };
  }, [onSelect, retry.onRetry, catalog]);
  const select = useCallback((id: string) => events.current.onSelect(id), []);
  // Capture the committed catalog at mutation start, not when an async response arrives.
  const update = useMemo(
    () => ({
      capture() {
        const source = events.current.catalog;
        return (result: WorkspaceThreads, moved: boolean) => {
          if (!source) return;
          if (source === events.current.catalog) {
            if (moved) list.current?.focus({ preventScroll: true });
            setEdited({ source, result });
          }
          events.current.onRetry();
        };
      },
    }),
    [],
  );
  // Preview-only rows are not authoritative. A failed switch must not disable
  // navigation between previously confirmed IDs; the host revalidates the target.
  const readOnlyRows = !display ? preview : null;
  if (readOnlyRows?.length) {
    return (
      <div role="group" aria-label="项目会话预览">
        <ul className="sidebar-thread-list" role="list">
          {readOnlyRows.map(({ id, title }) => (
            <li className="sidebar-item-row" key={id}>
              <span
                className="sidebar-item-link sidebar-thread"
                aria-current={active && currentId === id ? "true" : undefined}
              >
                <span className="sidebar-label" dir="auto">
                  {title.trim() || "未命名会话"}
                </span>
              </span>
            </li>
          ))}
        </ul>
        {retry.error && <SidebarRetry {...retry} />}
      </div>
    );
  }
  if (retry.error && !display) return <SidebarRetry {...retry} />;
  return (
    <div ref={list} tabIndex={-1} role="group" aria-label="项目会话">
      {retry.error && <SidebarRetry {...retry} />}
      {!display ? (
        <p className="sidebar-notice" role="status">
          <LoadingSkeleton key={path} scene="threads" label="正在同步会话列表…" />
        </p>
      ) : display.threads.length ? (
        <ThreadActionsLocked.Provider value={Boolean(actionsLocked || retry.error)}>
          <DeferQuickArchive.Provider value={display.threads.length > 32}>
            <ul className="sidebar-thread-list" role="list">
              {display.threads.map(({ id, title, updatedAt }) => (
                <ThreadRow
                  key={id}
                  id={id}
                  title={title}
                  updatedAt={updatedAt}
                  path={path}
                  pins={pins}
                  active={Boolean(active)}
                  current={Boolean(active && currentId === id)}
                  opening={openingId === id}
                  locked={retry.locked}
                  onSelect={select}
                  update={update}
                />
              ))}
            </ul>
          </DeferQuickArchive.Provider>
        </ThreadActionsLocked.Provider>
      ) : null}
    </div>
  );
}

const ThreadRow = memo(function ThreadRow({
  id,
  title,
  updatedAt,
  path,
  pins,
  active,
  current,
  opening,
  locked,
  onSelect,
  update,
}: Pick<ListProps, "path" | "pins" | "locked" | "onSelect"> & {
  id: string;
  title: string;
  updatedAt: number | undefined;
  active: boolean;
  current: boolean;
  opening: boolean;
  update: { capture: () => (result: WorkspaceThreads, moved: boolean) => void };
}) {
  const pinned = pins.keys.has(pinKey({ path, threadId: id }));
  const name = title.trim() || "未命名会话";
  return (
    <SidebarThreadActions
      workspacePath={path}
      threadId={id}
      title={name}
      {...(updatedAt === undefined ? {} : { updatedAt })}
      pin={{ path, threadId: id, title: name }}
      pins={pins}
      canEdit
      locked={locked}
      archiveBlocked={pinned ? "请先取消置顶，再归档此会话。" : undefined}
      onChanged={update}
    >
      <button
        type="button"
        className={`sidebar-item-link ${active ? "sidebar-thread" : "sidebar-inactive-thread"}`}
        disabled={locked}
        aria-current={current && !pinned ? "true" : undefined}
        data-opening={opening || undefined}
        onClick={() => onSelect(id)}
      >
        <span className="sidebar-label" dir="auto">
          {name}
        </span>
      </button>
    </SidebarThreadActions>
  );
});
