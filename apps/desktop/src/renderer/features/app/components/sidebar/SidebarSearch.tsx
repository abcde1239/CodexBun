import { useChatDirectory } from "@renderer/features/threads/hooks/useChatDirectory";
import { useId, useState } from "react";
import type { Workspace, WorkspaceThreads } from "@shared/workspace/workspace.ts";
import { maxChatBodyQuery, type ChatBodyHit } from "@shared/conversation/chatBodySearch.ts";
import { SidebarBodySearch } from "./SidebarBodySearch";

type Props = {
  workspace: Workspace | null | undefined;
  projects: Workspace[];
  navigation: WorkspaceThreads | null;
  threadLocked: boolean;
  projectLocked: boolean;
  onProject: (path: string) => void;
  onThread: (path: string, id: string) => void;
  onBodyHit?: (hit: ChatBodyHit) => Promise<boolean>;
  bodyLocked: boolean;
};

export function SidebarSearch({
  workspace,
  projects,
  navigation,
  threadLocked,
  projectLocked,
  onProject,
  onThread,
  onBodyHit,
  bodyLocked,
}: Props) {
  const [query, setQuery] = useState("");
  const [body, setBody] = useState(false);
  const scope = useId();
  const lookup = query.trim().toLowerCase();
  const folders = lookup ? projects.filter(({ name }) => name.toLowerCase().includes(lookup)) : [];
  const directory = useChatDirectory(!body, !!lookup && !body);
  const localPath = workspace?.kind === "projectless" ? "local-chat:" : workspace?.path;
  const currentRows = (workspace && navigation ? navigation.threads : []).map((row) => ({
    ...row,
    workspacePath: workspace!.path,
    projectName: workspace!.kind === "projectless" ? "" : workspace!.name,
  }));
  const currentIds = new Set(currentRows.map((row) => row.id));
  const matching = [
    ...currentRows,
    ...directory.filter((row) => row.workspacePath !== localPath || !currentIds.has(row.id)),
  ]
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .filter((row) => (row.title || "未命名会话").toLowerCase().includes(lookup));
  const threads = lookup ? matching : matching.slice(0, 12);
  return (
    <section role="search" aria-label="侧栏搜索">
      <input
        type="search"
        aria-label={body ? "搜索会话正文" : "搜索项目和会话"}
        placeholder={body ? "搜索会话正文" : "搜索项目和会话"}
        aria-describedby={scope}
        maxLength={body ? maxChatBodyQuery : undefined}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      {onBodyHit && (
        <button type="button" aria-pressed={body} onClick={() => setBody(!body)}>
          搜索会话正文
        </button>
      )}
      <p id={scope}>
        {body
          ? "搜索项目和无项目会话中已保存的消息。归档会话恢复后可搜索。"
          : "按项目名称或会话标题搜索。"}
      </p>
      {body && onBodyHit && (
        <SidebarBodySearch
          key={query.trim()}
          query={query.trim().slice(0, maxChatBodyQuery)}
          locked={bodyLocked}
          projectLocked={projectLocked}
          currentPath={localPath}
          onOpen={onBodyHit}
        />
      )}
      {!body && (
        <>
          {lookup && !folders.length && !threads.length && <p role="status">没有匹配结果</p>}
          {folders.length > 0 && (
            <div role="group" aria-label="匹配的项目">
              <h3>项目</h3>
              {folders.map(({ path, name }) => (
                <button
                  type="button"
                  title={path}
                  key={path}
                  disabled={threadLocked || projectLocked || workspace?.path === path}
                  onClick={() => onProject(path)}
                >
                  <span dir="auto">{name}</span>
                  {workspace?.path === path && "（当前项目）"}
                </button>
              ))}
            </div>
          )}
          {threads.length > 0 && (
            <div role="group" aria-label="匹配的会话">
              <h3>会话</h3>
              {threads.map(({ id, title, workspacePath, projectName }) => (
                <button
                  type="button"
                  key={JSON.stringify([workspacePath, id])}
                  disabled={threadLocked || (projectLocked && workspacePath !== workspace?.path)}
                  aria-current={
                    (workspacePath === workspace?.path && id === navigation?.activeThreadId) ||
                    undefined
                  }
                  onClick={() => onThread(workspacePath, id)}
                >
                  <span dir="auto">{title.trim() || "未命名会话"}</span>
                  {workspacePath !== workspace?.path && projectName && (
                    <small> · {projectName}</small>
                  )}
                  {workspacePath === workspace?.path &&
                    id === navigation?.activeThreadId &&
                    "（当前会话）"}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
