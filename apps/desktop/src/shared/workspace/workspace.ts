import type { InterruptTurn, RestoredTurn } from "../conversation/conversation.ts";

export type Workspace = {
  kind?: "projectless";
  name: string;
  path: string;
  sourceDirectories?: string[];
};
export type CodexProjectLink = { projectId: string; shareThreads: boolean };
export type CodexProjectEntry = { id: string; name: string; roots: string[] };
export type CodexProjectExchange = {
  codex: CodexProjectEntry[];
  local: { path: string; name: string; link?: CodexProjectLink }[];
};
export type CodexProjectAction =
  | { kind: "import"; projectId: string }
  | { kind: "export"; workspacePath: string }
  | { kind: "sharing"; workspacePath: string; enabled: boolean };
export type ProjectSourceDirectoryRequest = { workspacePath: string };
export type ProjectSourceSettings = {
  name: string;
  sourceDirectories: string[];
};
export type UpdateProjectSourceDirectoriesRequest = ProjectSourceDirectoryRequest & {
  sourceDirectories: string[];
} & (
    | { name?: never; expected?: ProjectSourceSettings }
    | {
        name: string;
        expected: ProjectSourceSettings;
      }
  );
export type OpenProjectTerminalRequest = {
  workspacePath: string;
  sourceDirectory?: string;
  cols?: number;
  rows?: number;
};
export type SavedProjectCatalog = { projects: Workspace[]; registeredCount: number };

export type ChatDirectoryEntry = {
  id: string;
  title: string;
  workspacePath: string;
  projectName: string;
  updatedAt?: number;
};

export type ArchivedChatList = { rows: ChatDirectoryEntry[]; unavailableProjects: number };
export type ChatArchiveRequest = { workspacePath: string; threadId: string; archived: boolean };

export type WorkspaceThreads = {
  activeThreadId: string | null;
  threads: { id: string; title: string; updatedAt?: number }[];
  archivedThreads?: { id: string; title: string }[];
  // Cache reuse requires the same linked project and sharing mode.
  catalogScope?: string;
};
/** Display metadata from verified engine history, never a write grant. */
export type ChildThreadRoute = {
  parentThreadId: string;
  continuation: "read-only" | "history-only";
};
export type RouteHistory = {
  threadId: string;
  turns: RestoredTurn[];
  modelDisplay?: import("../composer/composerModel.ts").ModelDisplay;
  childRoute?: ChildThreadRoute;
  revision: string;
};
export type ThreadRoute = WorkspaceThreads & { routeHistory?: RouteHistory | null };
export type ProjectRoute = Workspace & { navigation?: ThreadRoute };
export type ThreadAction =
  | { kind: "rename"; title: string }
  | { kind: "archive" }
  | { kind: "restore" };
export type ThreadActionRequest = { workspacePath: string; threadId: string; action: ThreadAction };
export type ThreadSelection = { workspacePath: string; threadId: string | null };

export type ThreadPeekRequest = { owner: InterruptTurn; peekId: string } & (
  | { kind: "list" }
  | { kind: "read"; threadId: string }
  | { kind: "cancel" }
);
export type ThreadPeekTurn = Pick<RestoredTurn, "turnId" | "prompt" | "imageCount"> & {
  replies: { id: string; text: string }[];
};
export type ThreadPeekResponse =
  | { kind: "list"; threads: WorkspaceThreads["threads"] }
  | { kind: "read"; turns: ThreadPeekTurn[] }
  | { kind: "cancel" };
export type WorkspacePickerSelection = { threadId: null };
