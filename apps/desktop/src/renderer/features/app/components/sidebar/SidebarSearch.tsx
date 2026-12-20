import { navigationMessages as navLabels } from "@renderer/features/app/navigationLocale";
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
    .filter((row) => (row.title || navLabels.untitled).toLowerCase().includes(lookup));
  const threads = lookup ? matching : matching.slice(0, 12);
  return (
    <section role="search" aria-label={navLabels.sidebarSearch}>
      <input
        type="search"
        aria-label={body ? navLabels.searchBody : navLabels.search}
        placeholder={body ? navLabels.searchBody : navLabels.search}
        aria-describedby={scope}
        maxLength={body ? maxChatBodyQuery : undefined}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      {onBodyHit && (
        <button type="button" aria-pressed={body} onClick={() => setBody(!body)}>
          {navLabels.searchBody}
        </button>
      )}
      <p id={scope}>{body ? navLabels.bodyHint : navLabels.searchHint}</p>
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
          {lookup && !folders.length && !threads.length && (
            <p role="status">{navLabels.noResults}</p>
          )}
          {folders.length > 0 && (
            <div role="group" aria-label={navLabels.matchingProjects}>
              <h3>{navLabels.projects}</h3>
              {folders.map(({ path, name }) => (
                <button
                  type="button"
                  title={path}
                  key={path}
                  disabled={threadLocked || projectLocked || workspace?.path === path}
                  onClick={() => onProject(path)}
                >
                  <span dir="auto">{name}</span>
                  {workspace?.path === path && navLabels.currentProject}
                </button>
              ))}
            </div>
          )}
          {threads.length > 0 && (
            <div role="group" aria-label={navLabels.matchingThreads}>
              <h3>{navLabels.chats}</h3>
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
                  <span dir="auto">{title.trim() || navLabels.untitled}</span>
                  {workspacePath !== workspace?.path && projectName && (
                    <small> · {projectName}</small>
                  )}
                  {workspacePath === workspace?.path &&
                    id === navigation?.activeThreadId &&
                    navLabels.currentChat}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
