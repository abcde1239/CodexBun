import { gitPreviewReads } from "./gitPreviewReads.ts";
import { sharedProjectRead } from "../../platform/sharedProjectRead.ts";
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { Workspace } from "@shared/workspace/workspace.ts";
import {
  readProjectDirectory,
  readProjectFile,
  readProjectFilePreview,
  saveProjectText,
  projectEntry,
  mutateProjectFile,
} from "../../platform/files/projectFiles.ts";
import { projectFileIndex } from "../../tools/files/projectIndex.ts";
import { createPullRequestGenerations } from "../git/generateGitHubPullRequest.ts";
import type {
  GitHubPullRequestGeneration,
  CancelGitHubPullRequestGeneration,
} from "@shared/git/githubPullRequests.ts";
import type { FileManagementRequests, FileMutation } from "@shared/workspace/fileManagement.ts";
import {
  prepareRepositoryAction,
  repositoryState,
  githubEntries,
  githubDetail,
} from "../../tools/git/actions.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { EnvironmentConfig, RepositoryAction } from "@shared/settings/programming.ts";
import { prepareEnvironmentAction } from "./environmentAction.ts";
import { fetchBeforeCreation, initializeCreatedWorktree } from "../worktrees/worktreeCreation.ts";
import { environmentStore } from "../../platform/storage/environmentStore.ts";
import {
  launchProjectEditor,
  openProjectFileInDefaultApp,
} from "../../platform/process/commandProcess.ts";
import { createProjectTerminals } from "../../tools/terminal/project.ts";
import type { ProjectFileRequest } from "@shared/workspace/projectFiles.ts";
import { createWorktreeReader } from "../../tools/git/worktreeReader.ts";
import { discoverRegisteredGitWorktreePaths } from "../../tools/git/repository.ts";
import type { GitComparisonSelection, GitComparisonTip } from "@shared/git/gitComparison.ts";
import {
  validWorktreeDirectoryPrefix,
  type LocalChatWorktreeRequest,
  type WorktreeCreationSteps,
} from "@shared/git/localChatWorktree.ts";
import type { GitDiffSelection } from "@shared/git/gitWorktree.ts";
import { unstageSelectedGitFile, type GitUnstageCandidate } from "../../tools/git/unstage.ts";
import { isBoundedGitRoot, runBoundedGitMutation } from "../../tools/git/boundedMutation.ts";
import type { GitBoundedMutationRequest } from "@shared/git/gitBoundedMutation.ts";
import { createGitUnstagePreviews } from "../../tools/git/unstagePreviews.ts";
import type { GitUnstageRequest } from "@shared/git/gitUnstage.ts";
import { createProjectOperations } from "./projectOperations.ts";
export { projectHasOperation } from "./projectOperations.ts";
import { listEnvironmentFiles, readLocalPreparation } from "../localChat/localPreparation.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";
import { retireWorktree, type WorktreeRetirementScope } from "../worktrees/worktreeRetirement.ts";

export function workspaceFor(path: string): Workspace {
  return { name: basename(path) || path, path };
}

import type { ConfirmGitUnstage, ConfirmBoundedGitMutation } from "../turns/windowApprovals.ts";
export type { ConfirmGitUnstage, ConfirmBoundedGitMutation } from "../turns/windowApprovals.ts";
export function createProjectTools({
  selectedProject,
  isCurrent,
  isSelected,
  writeBlocked,
  reserveNavigation,
  savedStore,
  readWorktreeActivity,
  assertProjectRoot,
  assertSourceDirectory,
  confirmGitUnstage,
  confirmBoundedGitMutation,
  resolveWorktreeParent,
  enrollWorktree,
}: {
  selectedProject: (path: string) => Workspace;
  isCurrent: (owner: Workspace) => boolean;
  isSelected: (owner: Workspace) => boolean;
  writeBlocked: () => boolean;
  reserveNavigation: () => () => void;
  savedStore: () => ThreadStore;
  readWorktreeActivity: (
    target: string,
  ) => Pick<WorktreeRetirementScope, "currentWorkspacePaths" | "activeWorkspacePaths">;
  assertProjectRoot: (path: string) => void;
  assertSourceDirectory: (path: string) => void;
  confirmGitUnstage?: ConfirmGitUnstage;
  confirmBoundedGitMutation?: ConfirmBoundedGitMutation;
  resolveWorktreeParent?: import("../../tools/git/worktreeParent.ts").ResolveWorktreeParent;
  enrollWorktree?: (repo: string, path: string) => Promise<void>;
}) {
  const terminal = createProjectTerminals({
    selectedProject,
    assertProjectRoot,
    resolveSourceDirectory(path, source) {
      const directory = savedStore().resolveProjectSourceDirectory(path, source);
      assertSourceDirectory(directory);
      return directory;
    },
  });
  const reader = createWorktreeReader();
  const previewReads = gitPreviewReads();
  const gitPreviews = createGitUnstagePreviews();
  const gitConsentLifetime = new AbortController();
  const prGenerations = createPullRequestGenerations(gitConsentLifetime.signal);
  const index = projectFileIndex(
    join(homedir(), ".codexbun", "file-index"),
    gitConsentLifetime.signal,
  );
  const operations = createProjectOperations({
    hasActiveSession: (path) => readWorktreeActivity(path).activeWorkspacePaths.includes(path),
    reserveNavigation,
    isCurrent,
    assertProjectRoot,
  });
  const environments = environmentStore(join(homedir(), ".codexbun", "environments"));
  const environmentConfig = environments.read;
  let gitWrite: Promise<unknown> | undefined;
  const statuses = sharedProjectRead<Awaited<ReturnType<typeof reader.status>>>();
  const directories = sharedProjectRead<Awaited<ReturnType<typeof readProjectDirectory>>>();
  function clearReads() {
    previewReads.invalidateList();
    reader.invalidateComparisons();
    statuses.clear();
    directories.clear();
  }
  let pendingToolReads = 0;
  async function readSelectedProject<T>(
    workspacePath: string,
    read: (cwd: string, owner: Workspace) => Promise<T>,
  ) {
    const owner = selectedProject(workspacePath);
    if (pendingToolReads >= 4) throw new Error("正在读取项目，请稍后重试。");
    pendingToolReads++;
    try {
      const result = await read(owner.path, owner);
      if (!isSelected(owner)) throw new Error("项目已切换，请重新打开项目工具。");
      return result;
    } finally {
      pendingToolReads--;
    }
  }

  function getRegisteredGitWorktrees({ workspacePath }: { workspacePath: string }) {
    return readSelectedProject(workspacePath, async (cwd) => {
      const index = savedStore();
      index.projectThreads(cwd);
      assertProjectRoot(cwd);
      const paths = await discoverRegisteredGitWorktreePaths(cwd, index.projectCatalog().paths);
      return paths.map(workspaceFor);
    });
  }

  async function verifyRegisteredGitWorktree({
    workspacePath,
    worktreePath,
  }: {
    workspacePath: string;
    worktreePath: string;
  }) {
    const owner = selectedProject(workspacePath);
    const target = await readSelectedProject(workspacePath, async (cwd) => {
      const index = savedStore();
      index.projectThreads(cwd);
      assertProjectRoot(cwd);
      // Use the registration's path, never a renderer-supplied Git directory or working directory.
      const registered = index.projectCatalog().paths.find((path) => path === worktreePath);
      if (!registered) throw new Error("该工作树尚未登记为项目。");
      const [verified] = await discoverRegisteredGitWorktreePaths(cwd, [registered]);
      if (!verified) throw new Error("无法验证该工作树与当前项目的关联。");
      return verified;
    });
    if (selectedProject(workspacePath) !== owner) throw new Error("项目已切换，请重新查找工作树。");
    return target;
  }

  function requireWorktreeSupport() {
    if (process.platform !== "win32" || !confirmBoundedGitMutation)
      throw new Error("当前桌面不支持通过应用内审批创建工作树。");
    return confirmBoundedGitMutation;
  }

  async function fetchForCreation(
    owner: Workspace,
    branch: string,
    steps: WorktreeCreationSteps | undefined,
    assertOwner: () => void,
  ) {
    if (steps?.fetchRemote === undefined) return true;
    const remote = steps.fetchRemote;
    return operations.withProjectOperation(owner.path, () =>
      fetchBeforeCreation(
        owner.path,
        branch,
        remote,
        assertOwner,
        requireWorktreeSupport(),
        gitConsentLifetime.signal,
      ),
    );
  }

  async function initialize(
    owner: Workspace,
    path: string,
    head: string | undefined,
    steps: WorktreeCreationSteps | undefined,
    assertOwner: () => void,
  ) {
    const action = steps?.environmentAction;
    if (action === undefined) return {};
    try {
      const initialization = await operations.withProjectOperation(path, () =>
        initializeCreatedWorktree(
          owner.path,
          path,
          head,
          action,
          environmentConfig,
          assertOwner,
          requireWorktreeSupport(),
          gitConsentLifetime.signal,
        ),
      );
      return { initialization };
    } catch (error) {
      return {
        initialization: "环境初始化未完成。" + (error instanceof Error ? error.message : ""),
      };
    }
  }

  async function createRegistered(request: LocalChatWorktreeRequest, forNewChat: boolean) {
    if (!request?.base || writeBlocked()) throw new Error("项目正忙，请刷新后再试。");
    const confirm = requireWorktreeSupport();
    const prefix = request.directoryPrefix === undefined ? "chat" : request.directoryPrefix;
    if (!validWorktreeDirectoryPrefix(prefix)) throw new Error("工作树目录命名前缀无效。");
    const owner = selectedProject(request.workspacePath);
    const store = savedStore();
    const assertOwner = () => {
      if (!isCurrent(owner)) throw new Error("项目已切换。");
      assertProjectRoot(owner.path);
      const { activeThreadId } = store.projectThreads(owner.path);
      if (forNewChat && activeThreadId !== null)
        throw new Error("只能为尚未发送的新聊天创建工作树。");
    };
    const { base, steps } = structuredClone(request);
    if (
      typeof base.ref !== "string" ||
      !base.ref.startsWith("refs/heads/") ||
      base.ref.length > 191 ||
      typeof base.oid !== "string"
    )
      throw new Error("请选择本地 Git 分支。");
    assertOwner();
    const releaseNavigation = reserveNavigation();
    gitPreviews.clear();
    const task = (async () => {
      if (!(await fetchForCreation(owner, base.ref.slice(11), steps, assertOwner))) return null;
      const mutation = await runBoundedGitMutation(
        owner.path,
        {
          kind: "worktree",
          branch: base.ref.slice(11),
          name: `${prefix}-${randomUUID().slice(0, 12)}`,
        },
        assertOwner,
        (title, details) =>
          confirm(
            owner.path,
            forNewChat ? title : "创建并登记本地工作树",
            details,
            gitConsentLifetime.signal,
          ),
        base,
        resolveWorktreeParent,
      );
      if (mutation.outcome === "cancelled") return null;
      if (mutation.outcome !== "worktree-created") throw new Error("未创建工作树。");
      const path = mutation.path;
      let preparation: Awaited<ReturnType<typeof readLocalPreparation>>;
      try {
        assertOwner();
        assertProjectRoot(path);
        const [verified] = await discoverRegisteredGitWorktreePaths(owner.path, [path]);
        assertOwner();
        if (verified !== path) throw new Error("Invalid Git worktree backlink");
        // Prefer the selected commit's copy. If none exists, carry the base
        // project's printable snapshot as review-only data, not a new file.
        preparation = forNewChat ? await readLocalPreparation(path) : { status: "missing" };
        if (forNewChat && preparation.status === "missing")
          preparation = await readLocalPreparation(owner.path);
        assertOwner();
        assertProjectRoot(path);
        store.registerCreatedWorktree(path);
      } catch (cause) {
        throw new Error(`已创建工作树但未能登记，请通过本地文件夹打开：${path}`, { cause });
      }
      // Enrollment is optional; a missing receipt always excludes the tree from automatic recovery.
      await enrollWorktree?.(owner.path, path).catch(() =>
        console.warn("未能登记自动回收凭据，工作树将保留。"),
      );
      const receipt = await initialize(owner, path, base.oid, steps, assertOwner);
      return { workspace: workspaceFor(path), preparation: { ...preparation, ...receipt } };
    })().finally(() => {
      clearReads();
      gitWrite = undefined;
      releaseNavigation();
    });
    gitWrite = task;
    return task;
  }

  return {
    verifyRegisteredGitWorktree,
    invalidateTerminal: terminal.invalidateTerminal,
    invalidatePreviews: () => {
      reader.cancel();
      previewReads.cancel();
      clearReads();
      gitPreviews.clear();
    },
    close() {
      reader.cancel();
      previewReads.cancel();
      clearReads();
      gitConsentLifetime.abort();
      const stopped = operations.close();
      return Promise.all([
        index.close(),
        gitWrite?.catch(() => {}),
        stopped,
        terminal.close(),
      ]).then(() => {});
    },
    handlers: {
      getRegisteredGitWorktrees,
      async archiveManagedWorktree(request: { workspacePath: string; worktreePath: string }) {
        const { workspacePath, worktreePath } = request ?? {};
        if (
          typeof worktreePath !== "string" ||
          !worktreePath ||
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(worktreePath)
        )
          throw new Error("工作树路径无效。");
        if (writeBlocked()) throw new Error("项目正忙，请刷新后再试。");
        if (!confirmBoundedGitMutation) throw new Error("当前桌面不支持通过应用内审批归档工作树。");
        const owner = selectedProject(workspacePath);
        assertProjectRoot(owner.path);
        const store = savedStore();
        const signal = gitConsentLifetime.signal;
        const releaseNavigation = reserveNavigation();
        const task = retireWorktree(
          {
            workspacePath: owner.path,
            worktreePath,
            readScope() {
              if (signal.aborted || !isCurrent(owner)) throw new Error("项目已切换或窗口已关闭。");
              return {
                registeredPaths: store.projectCatalog().paths,
                ...readWorktreeActivity(worktreePath),
              };
            },
            archiveProject: (path) => store.archiveProject(path),
          },
          async () =>
            (await confirmBoundedGitMutation(
              owner.path,
              "从 CodexBun 项目列表归档工作树？",
              `工作树：${worktreePath}\n文件、Git 历史及聊天记录都会保留。可通过打开该文件夹恢复项目。`,
              signal,
            )) && !signal.aborted,
        ).finally(() => {
          clearReads();
          gitWrite = undefined;
          releaseNavigation();
        });
        gitWrite = task;
        const result = await task;
        if (result.outcome === "blocked") {
          const reasons = {
            current: "工作树正在窗口中打开，请先切换项目。",
            "active-session": "工作树或窗口正在处理会话，请稍后再试。",
            unregistered: "项目或工作树未登记，或已归档。",
            "unverified-peer": "无法验证该工作树与当前项目的关联。",
          };
          throw new Error(reasons[result.reason]);
        }
        return result.outcome === "archived";
      },
      getLocalChatWorktreeOptions: ({ workspacePath }: { workspacePath: string }) =>
        readSelectedProject(workspacePath, async (cwd, owner) => {
          requireWorktreeSupport();
          assertProjectRoot(cwd);
          if (!(await isBoundedGitRoot(cwd)))
            throw new Error("请在已登记的主 Git 仓库根目录中创建工作树。");
          const { refs, truncated } = await reader.compare(cwd, owner, { kind: "refs" });
          assertProjectRoot(cwd);
          return { branches: refs, truncated };
        }),
      createLocalChatWorktree: (request: LocalChatWorktreeRequest) =>
        createRegistered(request, true),
      async createManagedWorktree(request: LocalChatWorktreeRequest) {
        const result = await createRegistered(request, false);
        if (!result) return null;
        const { initialization } = result.preparation;
        return initialization ? { ...result.workspace, initialization } : result.workspace;
      },
      async getProjectDirectory({ workspacePath, relativePath, cursor }: ProjectFileRequest) {
        const owner = selectedProject(workspacePath);
        if (
          typeof relativePath !== "string" ||
          (cursor !== undefined && !Number.isSafeInteger(cursor))
        )
          throw Error("目录参数无效。");
        return directories.run(owner, JSON.stringify([relativePath, cursor ?? 0]), () =>
          readSelectedProject(workspacePath, (cwd) =>
            readProjectDirectory(cwd, relativePath, cursor),
          ),
        );
      },
      getProjectFile: ({
        workspacePath,
        relativePath,
        documentRange,
        cursor,
      }: ProjectFileRequest) =>
        readSelectedProject(workspacePath, (cwd) =>
          readProjectFilePreview(cwd, relativePath, documentRange, cursor),
        ),
      getProjectFileEntry: ({ workspacePath, path }: { workspacePath: string; path: string }) =>
        readSelectedProject(workspacePath, (cwd) => projectEntry(cwd, path)),
      searchProjectIndex: ({
        workspacePath,
        query,
        contents,
        cursor,
        refresh,
        composer,
      }: FileManagementRequests["searchProjectIndex"]["params"]) =>
        readSelectedProject(workspacePath, (cwd) =>
          composer === true
            ? index.suggest(cwd, query)
            : index.search(cwd, query, contents, cursor, refresh),
        ),
      mutateProjectFile: async ({
        workspacePath,
        action,
      }: {
        workspacePath: string;
        action: FileMutation;
      }) => {
        if (writeBlocked()) throw new Error("项目正忙，未修改文件。");
        const owner = selectedProject(workspacePath);
        assertProjectRoot(owner.path);
        if (!action || !["create", "directory", "rename", "delete"].includes(action.kind))
          throw new Error("无效的文件操作。");
        const snapshot = structuredClone(action);
        if (snapshot.kind === "delete" || snapshot.kind === "rename") {
          const current = await projectEntry(owner.path, snapshot.path);
          if (current.revision !== snapshot.revision) throw new Error("文件已变化，请重新选择。");
          const allowed = await confirmBoundedGitMutation?.(
            owner.path,
            snapshot.kind === "delete" ? "永久删除文件" : "重命名文件",
            `${snapshot.path}${snapshot.kind === "rename" ? "\n新路径：" + snapshot.destination : "\n此操作不会删除目录或其他文件。"}`,
            gitConsentLifetime.signal,
          );
          if (!allowed) return null;
        }
        const result = await mutateProjectFile(owner.path, snapshot, () => {
          gitConsentLifetime.signal.throwIfAborted();
          if (!isSelected(owner) || writeBlocked())
            throw new Error("项目已切换或正忙，未修改文件。");
          assertProjectRoot(owner.path);
        });
        clearReads();
        index.invalidate(owner.path);
        return result;
      },
      saveProjectFile: ({
        workspacePath,
        relativePath,
        original,
        text,
      }: {
        workspacePath: string;
        relativePath: string;
        original: string;
        text: string;
      }) =>
        readSelectedProject(workspacePath, (cwd, owner) =>
          saveProjectText(cwd, relativePath, original, text, () => {
            if (!isSelected(owner) || writeBlocked())
              throw new Error("项目已切换或正忙，未保存文件。");
          }).then((result) => {
            clearReads();
            index.invalidate(cwd);
            return result;
          }),
        ),
      openProjectFileInEditor: ({
        workspacePath,
        relativePath,
      }: {
        workspacePath: string;
        relativePath: string;
      }) =>
        readSelectedProject(workspacePath, async (cwd, owner) => {
          await readProjectFile(cwd, relativePath);
          const editor = (await environmentConfig(cwd)).editor;
          const path = resolve(cwd, relativePath);
          const assertCurrent = () => {
            if (!isSelected(owner)) throw new Error("项目已切换，请重新打开文件。");
          };
          if (editor === "system") return openProjectFileInDefaultApp(path, assertCurrent);
          assertCurrent();
          await launchProjectEditor(cwd, path, editor, assertCurrent);
        }),
      cancelGitHubPullRequestGeneration: (params: CancelGitHubPullRequestGeneration["params"]) =>
        prGenerations.cancel(params),
      generateGitHubPullRequest: (params: GitHubPullRequestGeneration["params"]) =>
        readSelectedProject(params.workspacePath, (cwd) => prGenerations.generate(cwd, params)),
      getRepositoryState: ({ workspacePath }: { workspacePath: string }) =>
        readSelectedProject(workspacePath, (cwd) => repositoryState(cwd)),
      startRepositoryAction: async ({
        workspacePath,
        action,
      }: {
        workspacePath: string;
        action: RepositoryAction;
      }) => {
        if (writeBlocked()) throw new Error("项目正忙，请刷新后再试。");
        const owner = selectedProject(workspacePath);
        assertProjectRoot(owner.path);
        const prepared = await prepareRepositoryAction(
          owner.path,
          action,
          gitConsentLifetime.signal,
        );
        const allowed = await confirmBoundedGitMutation?.(
          owner.path,
          `确认 Git 操作：${action.kind}`,
          prepared.details,
          gitConsentLifetime.signal,
        );
        if (!allowed) return null;
        if (!isCurrent(owner) || writeBlocked())
          throw new Error("项目已切换或正忙，未开始 Git 操作。");
        return operations.start(owner, prepared.execute);
      },
      getProjectOperation: operations.get,
      cancelProjectOperation: operations.cancel,
      listGitHubEntries: ({
        workspacePath,
        kind,
      }: {
        workspacePath: string;
        kind: "issue" | "pr";
      }) =>
        readSelectedProject(workspacePath, (cwd) =>
          githubEntries(cwd, kind, gitConsentLifetime.signal),
        ),
      getGitHubDetail: ({
        workspacePath,
        kind,
        number,
      }: {
        workspacePath: string;
        kind: "issue" | "pr";
        number: number;
      }) =>
        readSelectedProject(workspacePath, (cwd) =>
          githubDetail(cwd, kind, number, gitConsentLifetime.signal),
        ),
      async listProjectEnvironmentFiles(this: void, { workspacePath }: { workspacePath: string }) {
        savedStore().assertSourceProject(workspacePath);
        const files = await listEnvironmentFiles(workspacePath);
        savedStore().assertSourceProject(workspacePath);
        return files;
      },
      async previewEnvironmentFile(
        this: void,
        { workspacePath, name }: { workspacePath: string; name?: string },
      ) {
        savedStore().assertSourceProject(workspacePath);
        const result = await readLocalPreparation(workspacePath, name);
        savedStore().assertSourceProject(workspacePath);
        return result;
      },
      getProjectEnvironment: ({ workspacePath }: { workspacePath: string }) => {
        savedStore().assertSourceProject(workspacePath);
        return environmentConfig(workspacePath);
      },
      saveProjectEnvironment: async ({
        workspacePath,
        config,
      }: {
        workspacePath: string;
        config: EnvironmentConfig;
      }) =>
        (async () => {
          savedStore().assertSourceProject(workspacePath);
          return environments.save(workspacePath, config);
        })(),
      runEnvironmentAction: async ({
        workspacePath,
        id,
        revision,
      }: {
        workspacePath: string;
        id: string;
        revision: string;
      }) => {
        if (writeBlocked()) throw new Error("项目正忙。");
        const owner = selectedProject(workspacePath);
        const action = await prepareEnvironmentAction(environmentConfig, owner.path, owner.path, {
          id,
          revision,
        });
        const allowed = await confirmBoundedGitMutation?.(
          owner.path,
          action.title,
          action.details,
          gitConsentLifetime.signal,
        );
        if (!allowed) return null;
        await action.verify();
        if (!isCurrent(owner) || writeBlocked()) throw new Error("项目已切换或正忙。");
        return operations.start(owner, action.execute);
      },
      ...terminal.handlers,
      async getGitWorktreeStatus({ workspacePath }: { workspacePath: string }) {
        return statuses.run(selectedProject(workspacePath), workspacePath, () =>
          readSelectedProject(workspacePath, async (cwd, owner) => {
            const snapshot = previewReads.invalidateList();
            const status = await reader.status(cwd);
            if (isSelected(owner)) previewReads.remember(owner, status, snapshot);
            return process.platform === "win32" &&
              confirmBoundedGitMutation &&
              status.isRepository &&
              status.branch &&
              (await isBoundedGitRoot(cwd))
              ? { ...status, boundedWrites: true as const }
              : status;
          }),
        );
      },
      getGitWorktreeDiff: async ({
        workspacePath,
        selection,
        ignoreWhitespaceChanges,
      }: {
        workspacePath: string;
        selection: GitDiffSelection;
        ignoreWhitespaceChanges?: boolean;
      }) => {
        const generation = gitPreviews.generation();
        const selected = selectedProject(workspacePath);
        return previewReads.run(selected, selection?.path, (signal, listedModification) =>
          readSelectedProject(workspacePath, async (cwd, owner) => {
            if (selected !== owner) throw new Error("项目已切换，请重新打开项目工具。");
            let candidate: GitUnstageCandidate | undefined;
            const diff = await reader.diff(
              cwd,
              selection,
              ignoreWhitespaceChanges,
              (value) => {
                candidate = value;
              },
              { signal, listedModification },
            );
            signal.throwIfAborted();
            const ticket =
              candidate && isSelected(owner) && gitPreviews.issue(generation, candidate);
            return ticket ? { ...diff, unstageTicket: ticket } : diff;
          }),
        );
      },
      async runBoundedGitMutation(this: void, request: GitBoundedMutationRequest) {
        if (!request || writeBlocked() || pendingToolReads)
          throw new Error("项目正忙，请刷新后再试。");
        const owner = selectedProject(request.workspacePath);
        const assertOwner = () => {
          if (!isCurrent(owner)) throw new Error("项目已切换。");
          assertProjectRoot(owner.path);
        };
        assertOwner();
        const releaseNavigation = reserveNavigation();
        gitPreviews.clear();
        const action = structuredClone(request.action);
        const task = (async () => {
          if (
            action.kind === "worktree" &&
            !(await fetchForCreation(owner, action.branch, action.steps, assertOwner))
          )
            return { outcome: "cancelled" as const };
          const result = await runBoundedGitMutation(
            owner.path,
            action,
            assertOwner,
            (title, details) =>
              confirmBoundedGitMutation?.(owner.path, title, details, gitConsentLifetime.signal) ??
              Promise.resolve(false),
            undefined,
            resolveWorktreeParent,
          );
          if (result.outcome === "worktree-created" && action.kind === "worktree") {
            const receipt = await initialize(
              owner,
              result.path,
              result.commit,
              action.steps,
              assertOwner,
            );
            return { ...result, ...receipt };
          }
          return result;
        })().finally(() => {
          clearReads();
          gitWrite = undefined;
          releaseNavigation();
        });
        gitWrite = task;
        return task;
      },
      async unstageGitFile(this: void, request: GitUnstageRequest) {
        if (!request || request.confirmed !== true) throw new Error("请先确认取消暂存。");
        if (writeBlocked() || pendingToolReads) throw new Error("项目正忙，请刷新后检查暂存状态。");
        const owner = selectedProject(request.workspacePath);
        const assertOwner = () => {
          if (!isCurrent(owner)) throw new Error("项目已切换。");
          assertProjectRoot(owner.path);
        };
        assertOwner();
        const expected = gitPreviews.take(request.ticket, request.path);
        if (!expected) throw new Error("暂存预览已失效，请刷新后重新选择文件。");
        // Hold the navigation reservation through host consent and the write.
        const releaseNavigation = reserveNavigation();
        const task = Promise.resolve()
          .then(async () => {
            assertOwner();
            // The renderer flag and one-use ticket identify the request, not human consent.
            let allowed = false;
            try {
              allowed =
                (await confirmGitUnstage?.(
                  owner.path,
                  expected.path,
                  gitConsentLifetime.signal,
                )) === true;
            } catch {
              // An unavailable system prompt must never authorize a write.
            }
            if (!allowed) throw new Error("未获得应用内审批，未取消暂存。");
            assertOwner();
            return unstageSelectedGitFile(owner.path, expected, assertOwner);
          })
          .finally(() => {
            clearReads();
            gitWrite = undefined;
            releaseNavigation();
          });
        gitWrite = task;
        return task;
      },
      getGitComparisonRefs: ({ workspacePath }: { workspacePath: string }) =>
        readSelectedProject(workspacePath, (cwd, owner) =>
          reader.compare(cwd, owner, { kind: "refs" }),
        ),
      getGitComparisonHistory: ({
        workspacePath,
        tip,
      }: {
        workspacePath: string;
        tip: GitComparisonTip;
      }) =>
        readSelectedProject(workspacePath, (cwd, owner) =>
          reader.compare(cwd, owner, { kind: "history", tip }),
        ),
      getGitComparisonStats: ({
        workspacePath,
        selection,
      }: {
        workspacePath: string;
        selection: GitComparisonSelection;
      }) =>
        readSelectedProject(workspacePath, (cwd, owner) =>
          reader.compare(cwd, owner, { kind: "stats", selection }),
        ),
      getGitComparisonPatch: ({
        workspacePath,
        selection,
        path,
      }: {
        workspacePath: string;
        selection: GitComparisonSelection;
        path: string;
      }) =>
        readSelectedProject(workspacePath, async (cwd, owner) => {
          assertProjectRoot(cwd);
          const patch = await reader.compare(cwd, owner, { kind: "patch", selection, path });
          assertProjectRoot(cwd);
          return patch;
        }),
    },
  };
}
