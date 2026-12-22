import type { GitHubPullRequestAction } from "../git/githubPullRequests.ts";

export type ProjectScope = { workspacePath: string };
export type SaveProjectFile = ProjectScope & {
  relativePath: string;
  original: string;
  text: string;
};
export type RepositoryState = {
  branch: string;
  head: string;
  branches: string[];
  remotes: { name: string; url: string }[];
};
export type RepositoryAction =
  | { kind: "fetch" | "pull" | "push" | "push-with-lease"; remote: string; branch: string }
  | { kind: "checkout" | "create-branch"; branch: string }
  | { kind: "checkout-pr"; number: number }
  | GitHubPullRequestAction;
export type Operation = {
  id: string;
  status: "running" | "completed" | "failed" | "cancelled";
  output: string;
  exitCode: number | null;
  truncated: boolean;
};
export type GitHubEntry = { number: number; title: string; body: string; url: string };
export type GitHubDetail = GitHubEntry & {
  comments: { author: string; body: string }[];
  diff?: string;
  pullRequest?: { state: "OPEN" | "CLOSED" | "MERGED"; isDraft: boolean };
};
export type EnvironmentAction = {
  id: string;
  name: string;
  command: string;
  shell: "powershell" | "cmd" | "bash" | "wsl";
};
export type EnvironmentConfig = {
  revision: string;
  actions: EnvironmentAction[];
  editor: "code" | "notepad" | "system";
  shell: EnvironmentAction["shell"];
};
export type EnvironmentDefaults = Pick<EnvironmentConfig, "revision" | "shell" | "editor">;
// A created thread does not establish whether its first prompt was accepted.
export type DesktopChildReceipt = { threadId: string } & (
  | { started: boolean; delivery?: never }
  | { started?: never; delivery: "unconfirmed" }
);
export type ProgrammingRequests = {
  getDefaultEnvironment: { params: undefined; response: EnvironmentDefaults };
  saveDefaultEnvironment: {
    params: { config: EnvironmentDefaults };
    response: EnvironmentDefaults;
  };
  createGitHubChat: {
    params: ProjectScope & { kind: "issue" | "pr"; number: number; question: string };
    response: DesktopChildReceipt;
  };
  saveProjectFile: { params: SaveProjectFile; response: { saved: true } };
  openProjectFileInEditor: { params: ProjectScope & { relativePath: string }; response: void };
  getRepositoryState: { params: ProjectScope; response: RepositoryState };
  startRepositoryAction: {
    params: ProjectScope & { action: RepositoryAction };
    response: Operation | null;
  };
  getProjectOperation: { params: ProjectScope & { id: string }; response: Operation };
  cancelProjectOperation: { params: ProjectScope & { id: string }; response: void };
  listGitHubEntries: { params: ProjectScope & { kind: "issue" | "pr" }; response: GitHubEntry[] };
  getGitHubDetail: {
    params: ProjectScope & { kind: "issue" | "pr"; number: number };
    response: GitHubDetail;
  };
  listProjectEnvironmentFiles: {
    params: ProjectScope;
    response: { names: string[]; truncated: boolean };
  };
  previewEnvironmentFile: {
    params: ProjectScope & { name?: string };
    response: import("../git/localChatWorktree.ts").LocalPreparation;
  };
  getProjectEnvironment: { params: ProjectScope; response: EnvironmentConfig };
  saveProjectEnvironment: {
    params: ProjectScope & { config: EnvironmentConfig };
    response: EnvironmentConfig;
  };
  runEnvironmentAction: {
    params: ProjectScope & { id: string; revision: string };
    response: Operation | null;
  };
  cloneRepository: { params: { url: string; name: string }; response: { path: string } | null };
  cancelRepositoryClone: { params: undefined; response: void };
};
