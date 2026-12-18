import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { useRef, useState } from "react";
import type { WorkspaceThreads } from "@shared/workspace/workspace.ts";
import type { SidebarThreadPreview } from "@renderer/features/workspaces/hooks/useWorkspaceThreads";

import { SidebarThreadActions } from "../menus/SidebarThreadActions";
import { pinKey, type SidebarPins } from "../../hooks/useSidebarPins";

type RetryProps = { error: string; locked: boolean; onRetry: () => void };
export function SidebarRetry({ error, locked, onRetry }: RetryProps) {
  return (
    <div className="sidebar-notice">
      <p className="sidebar-error" role="alert">
        {error}
      </p>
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
  currentId?: string | null;
  onSelect: (id: string) => void;
};
export function SidebarThreads({
  catalog,
  preview,
  active,
  actionsLocked,
  currentId,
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
  function update(result: WorkspaceThreads, moved: boolean) {
    if (!catalog) return;
    if (moved) list.current?.focus({ preventScroll: true });
    setEdited({ source: catalog, result });
    retry.onRetry();
  }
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
        <ul className="sidebar-thread-list" role="list">
          {display.threads.map(({ id, title, updatedAt }) => {
            const pinned = pins.keys.has(pinKey({ path, threadId: id }));
            const name = title.trim() || "未命名会话";
            return (
              <SidebarThreadActions
                key={id}
                workspacePath={path}
                threadId={id}
                title={name}
                {...(updatedAt === undefined ? {} : { updatedAt })}
                pin={{ path, threadId: id, title: name }}
                pins={pins}
                canEdit
                locked={retry.locked || Boolean(actionsLocked || retry.error)}
                archiveBlocked={pinned ? "请先取消置顶，再归档此会话。" : undefined}
                onChanged={update}
              >
                <button
                  type="button"
                  className={`sidebar-item-link ${active ? "sidebar-thread" : "sidebar-inactive-thread"}`}
                  disabled={retry.locked}
                  aria-current={active && currentId === id && !pinned ? "true" : undefined}
                  onClick={() => onSelect(id)}
                >
                  <span className="sidebar-label" dir="auto">
                    {name}
                  </span>
                </button>
              </SidebarThreadActions>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
