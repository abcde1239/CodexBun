import type {
  Workspace,
  ChatDirectoryEntry,
  ArchivedChatList,
} from "@shared/workspace/workspace.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import { listLocalChats, localChatTitle } from "./localScratch.ts";
import { mergeThreads, type createThreadCatalog } from "../threads/threadCatalog.ts";

export function createChatDirectory({
  savedStore,
  localChatIndex,
  threadCatalog,
  savedWorkspace,
  isClosed,
}: {
  savedStore: () => ThreadStore;
  localChatIndex: () => string | undefined;
  threadCatalog: Pick<ReturnType<typeof createThreadCatalog>, "cachedRows" | "readProjectThreads">;
  savedWorkspace: (
    path: string,
    settings: ReturnType<ThreadStore["savedProjectCatalog"]>["projects"][number],
  ) => Workspace;
  isClosed: () => boolean;
}) {
  return {
    listSavedProjects(this: void) {
      const { registeredCount, projects } = savedStore().savedProjectCatalog();
      return {
        registeredCount,
        projects: projects.map((project) => savedWorkspace(project.path, project)),
      };
    },
    async listChatDirectory(this: void, options?: { discover: boolean }) {
      const index = savedStore();
      if (options?.discover) {
        // Use only registered scopes. Existing live reads coalesce in the project catalog.
        for (const project of index.savedProjectCatalog().projects) {
          if (isClosed()) break;
          if (threadCatalog.cachedRows(project.path) === undefined)
            await threadCatalog.readProjectThreads(project.path).catch(() => {});
        }
      }
      const base = localChatIndex();
      const rows: ChatDirectoryEntry[] = (base ? listLocalChats(base) : []).map((row) => ({
        ...row,
        workspacePath: "local-chat:",
        projectName: "",
      }));
      for (const { project, catalog: local } of index.savedThreadDirectory()) {
        const catalog = mergeThreads(local, threadCatalog.cachedRows(project.path, project));
        const projectName = savedWorkspace(project.path, project).name;
        for (const row of catalog.threads)
          rows.push({
            ...row,
            workspacePath: project.path,
            projectName,
          });
      }
      return rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    },
    listArchivedChats(this: void): ArchivedChatList {
      const index = savedStore();
      const { projects, registeredCount } = index.savedProjectCatalog();
      let unavailableProjects = registeredCount - projects.length;
      const base = localChatIndex();
      const rows: ChatDirectoryEntry[] = (base ? listLocalChats(base, true) : []).map((row) => ({
        ...row,
        workspacePath: "local-chat:",
        projectName: "",
      }));
      for (const project of projects) {
        try {
          const local = index.projectThreads(project.path, { forNavigation: true });
          const name = savedWorkspace(project.path, project).name;
          for (const row of mergeThreads(local).archivedThreads ?? [])
            rows.push({ ...row, workspacePath: project.path, projectName: name });
        } catch {
          unavailableProjects++;
        }
      }
      return { rows, unavailableProjects };
    },
    listSavedLocalChats(this: void) {
      const base = localChatIndex();
      return base ? listLocalChats(base) : [];
    },
    localChatTitle(this: void, threadId: string) {
      const base = localChatIndex();
      return base && localChatTitle(base, threadId);
    },
  };
}
