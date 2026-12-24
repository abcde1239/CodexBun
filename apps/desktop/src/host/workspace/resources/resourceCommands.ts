import type { WorkspaceRuntime } from "../lanes/runtime.ts";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { readHookCatalog } from "../../codex/resources/hookCatalog.ts";
import { readEffectivePolicy } from "../../codex/turns/effectivePolicy.ts";
import type { NativeMemorySnapshot } from "@shared/settings/effectivePolicy.ts";
import type { ComposerResourceRequest } from "@shared/composer/composerResources.ts";
import type { McpSource } from "@shared/resources/mcpApps.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import {
  childTaskBatchSize,
  type ChildTasksRequest,
  type ChildTasksSnapshot,
  type StopChildTaskRequest,
} from "@shared/conversation/childThreadStatus.ts";
import { createChildTaskReview } from "../../orchestration/delegation/childTaskReview.ts";
import {
  inspectSavedChildTasks,
  readChildEffectEvidence,
  readParentEffectEvidence,
} from "../../codex/threads/childThreadStatus.ts";
import { rejectComposerResourceHandles } from "../../codex/resources/composerResources.ts";
import type { MainChatPermissionMode } from "@shared/settings/permissions.ts";
import { listAttachedThreads, readAttachedThread } from "../../codex/threads/attachedThreads.ts";
import type {
  AttachedThreadQuery,
  AttachedHistoryQuery,
  SideChatRequest,
} from "@shared/conversation/sidechat.ts";
import { availableSendPolicies } from "../../codex/turns/permissionAdapter.ts";
import { discoverMcpDirectory } from "../../codex/resources/mcpDirectory.ts";
import { isArchivedRoute, rejectArchivedRoute } from "../threads/threadCatalog.ts";
export function createResourceCommands({
  state,
  engineCwd,
  assertProjectRoot,
  options,
  retired,
  ownedThreadId,
  selectedTarget,
  discovery,
  selectedProject,
  store,
  sideChat,
  sharedSideChat,
  sideConversationTools,
  requestIds,
  mcp,
}: WorkspaceRuntime) {
  const beginReview = createChildTaskReview({ readChildEffectEvidence, readParentEffectEvidence });
  // A single lease marker per gateway; neither the marker nor pending reviews
  // keep a retired or disconnected App Server connection alive.
  let lastChildRoute:
    | { owner: WeakRef<object>; connection?: WeakRef<object>; generation: string }
    | undefined;
  function childGeneration(owner: object, connection: object | undefined) {
    if (
      lastChildRoute?.owner.deref() !== owner ||
      (connection
        ? lastChildRoute.connection?.deref() !== connection
        : lastChildRoute.connection !== undefined)
    ) {
      lastChildRoute = {
        owner: new WeakRef(owner),
        connection: connection && new WeakRef(connection),
        generation: randomUUID(),
      };
    }
    return lastChildRoute.generation;
  }
  function attachedOwner({ workspacePath, parentThreadId }: AttachedThreadQuery) {
    const owner = selectedProject(workspacePath);
    if (!isCodexThreadId(parentThreadId) || ownedThreadId(owner) !== parentThreadId)
      throw new Error("侧聊所属会话已切换。");
    const catalog = store?.projectThreads(owner.path);
    if (catalog) rejectArchivedRoute(catalog, parentThreadId);
    return owner;
  }
  function childRoute(workspacePath: string, parent: string, ids: string[]) {
    if (
      !isCodexThreadId(parent) ||
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > childTaskBatchSize ||
      !ids.every(
        (id) => isCodexThreadId(id) && id === id.toLowerCase() && id !== parent.toLowerCase(),
      )
    )
      throw new Error("子会话标识无效。");
    const owner = selectedProject(workspacePath);
    const assertCurrent = (target?: string) => {
      if (selectedProject(workspacePath) !== owner || ownedThreadId(owner) !== parent)
        throw new Error("父会话已切换。");
      const catalog = store?.projectThreads(owner.path);
      if (catalog) {
        rejectArchivedRoute(catalog, parent);
        if (target) rejectArchivedRoute(catalog, target);
      }
      return catalog;
    };
    const currentConnection = () => {
      const session = state.session;
      if (session?.threadId === parent && !retired.has(session) && !session.isDisconnected?.())
        return session;
    };
    const live = currentConnection();
    const assertConnectionCurrent = () => {
      // A saved probe is bound to the absence of a live connection, too.
      if (currentConnection() !== live) throw new Error("会话连接已切换。");
    };
    return { owner, live, assertCurrent, assertConnectionCurrent };
  }
  return {
    // A mobile observation must not replace a desktop review or start another engine.
    async readMobileChildren(
      this: void,
      { workspacePath, parentThreadId, childIds }: ChildTasksRequest,
      signal: AbortSignal,
    ) {
      const { live, assertCurrent, assertConnectionCurrent } = childRoute(
        workspacePath,
        parentThreadId,
        childIds,
      );
      signal.throwIfAborted();
      const before = assertCurrent();
      const ids = childIds.filter((id) => !before || !isArchivedRoute(before, id));
      if (!ids.length || !live?.inspectChildTasks) return [];
      const tasks = await live.inspectChildTasks(ids, signal);
      signal.throwIfAborted();
      const after = assertCurrent();
      assertConnectionCurrent();
      return tasks.filter(({ id }) => ids.includes(id) && (!after || !isArchivedRoute(after, id)));
    },
    async getChildTasks(
      this: void,
      { workspacePath, parentThreadId, childIds, review }: ChildTasksRequest,
    ): Promise<ChildTasksSnapshot> {
      const { owner, live, assertCurrent, assertConnectionCurrent } = childRoute(
        workspacePath,
        parentThreadId,
        childIds,
      );
      const before = assertCurrent();
      const generation = childGeneration(owner, live);
      const finishReview = beginReview(workspacePath, parentThreadId, review);
      const completeReview = (
        tasks: ChildTasksSnapshot["tasks"],
        visible: (id: string) => boolean,
      ) => {
        const overlaps = finishReview(generation, tasks, visible);
        if (overlaps === null) throw new Error("子会话查阅已失效，请刷新后重试。");
        return overlaps;
      };
      const visibleIds = before ? childIds.filter((id) => !isArchivedRoute(before, id)) : childIds;
      if (!visibleIds.length) {
        const overlaps = completeReview([], (id) => !before || !isArchivedRoute(before, id));
        return { generation, live: false, tasks: [], ...(overlaps && { overlaps }) };
      }
      const controller = new AbortController();
      state.childStatusRead?.abort();
      state.childStatusRead = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      try {
        const tasks = live?.inspectChildTasks
          ? await live.inspectChildTasks(visibleIds, signal)
          : await inspectSavedChildTasks(
              workspacePath,
              options.binary,
              parentThreadId,
              visibleIds,
              signal,
            );
        signal.throwIfAborted();
        const after = assertCurrent();
        assertConnectionCurrent();
        const visible = (id: string) => !after || !isArchivedRoute(after, id);
        const overlaps = completeReview(tasks, visible);
        return {
          generation,
          live: Boolean(live?.inspectChildTasks),
          tasks: tasks.filter(({ id }) => visible(id)),
          ...(overlaps && { overlaps }),
        };
      } finally {
        if (state.childStatusRead === controller) state.childStatusRead = undefined;
      }
    },
    async stopChildTask(
      this: void,
      { workspacePath, parentThreadId, childThreadId, expectedTurnId }: StopChildTaskRequest,
    ) {
      const { live, assertCurrent, assertConnectionCurrent } = childRoute(
        workspacePath,
        parentThreadId,
        [childThreadId],
      );
      assertCurrent(childThreadId);
      if (!live?.interruptChildTask || typeof expectedTurnId !== "string") return false;
      return live.interruptChildTask(
        childThreadId,
        expectedTurnId,
        AbortSignal.timeout(10000),
        () => {
          assertCurrent(childThreadId);
          assertConnectionCurrent();
        },
      );
    },
    async listWorkspaceHooks(
      this: void,
      { workspacePath }: { workspacePath?: string },
      signal: AbortSignal,
    ) {
      const owner = state.current;
      if (workspacePath !== owner?.path || state.windowClosed || state.changing)
        throw new Error("工作区已切换。");
      const cwd = owner ? engineCwd(owner) : homedir();
      if (owner) assertProjectRoot(cwd);
      const catalog = await readHookCatalog(cwd, options.binary, signal);
      if (state.current !== owner || state.windowClosed || state.changing)
        throw new Error("工作区已切换。");
      return catalog;
    },

    async getEffectivePolicy(
      this: void,
      { workspacePath }: { workspacePath?: string },
      signal: AbortSignal,
    ) {
      const owner = state.current;
      if (workspacePath !== owner?.path || state.windowClosed || state.changing)
        throw new Error("工作区已切换。");
      const cwd = owner ? engineCwd(owner) : homedir();
      if (owner) assertProjectRoot(cwd);
      const report = await readEffectivePolicy(
        cwd,
        options.binary,
        signal,
        options.readEngineOverrides?.() ?? {},
      );
      if (state.current !== owner || state.windowClosed || state.changing)
        throw new Error("工作区已切换。");
      const verifiedMode =
        owner &&
        state.session &&
        !retired.has(state.session) &&
        !state.session.isDisconnected?.() &&
        state.session.threadId === ownedThreadId(owner)
          ? state.session.verifiedMode
          : undefined;
      const memoryThreadId =
        verifiedMode && owner?.kind !== "projectless" && state.session?.readNativeMemory
          ? state.session.threadId
          : undefined;
      return { cwd, ...report, verifiedMode, memoryThreadId };
    },

    async readNativeMemory(
      this: void,
      { workspacePath, threadId }: { workspacePath: string; threadId: string },
      signal: AbortSignal,
    ): Promise<NativeMemorySnapshot> {
      const owner = selectedProject(workspacePath);
      if (state.windowClosed || state.changing || state.current !== owner)
        throw new Error("工作区已切换。");
      const session = state.session;
      const current = () =>
        state.current === owner &&
        !state.windowClosed &&
        !state.changing &&
        !!session &&
        state.session === session &&
        !retired.has(session) &&
        !session.isDisconnected?.() &&
        isCodexThreadId(threadId) &&
        session.threadId === threadId &&
        ownedThreadId(owner) === threadId;
      if (!session?.readNativeMemory || !current()) return { state: "inactive", summary: null };
      const result = await session.readNativeMemory(signal);
      signal.throwIfAborted();
      if (!current()) return { state: "inactive", summary: null };
      return result;
    },
    getMainChatPermissionModes: ({
      workspacePath,
    }: {
      workspacePath: string;
    }): MainChatPermissionMode[] => {
      const owner = selectedTarget(workspacePath);
      if (owner.kind === "projectless") {
        engineCwd(owner);
        return ["request-approval", "read-only"];
      }
      assertProjectRoot(owner.path);
      return availableSendPolicies(options.fullAccessAvailable?.());
    },

    diagnoseAutoReviewPrerequisites: discovery.diagnoseAutoReviewPrerequisites,

    async listMcpDirectory(this: void, { workspacePath }: { workspacePath: string }) {
      const owner = selectedProject(workspacePath);
      assertProjectRoot(owner.path);
      const loaded = state.session;
      if (
        state.mcpRead?.owner === owner &&
        state.mcpRead.session === loaded &&
        !state.mcpRead.controller.signal.aborted
      )
        return state.mcpRead.result;
      state.mcpRead?.controller.abort();
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
      async function read() {
        let abort = () => {};
        try {
          // Bound connection setup and cleanup too; every inventory page also
          // uses this signal to abandon its own receipt.
          signal.throwIfAborted();
          const expired = new Promise<never>((_, reject) => {
            abort = () => reject(new Error("Expired MCP query"));
            signal.addEventListener("abort", abort, { once: true });
          });
          const result = await Promise.race([
            expired,
            loaded
              ? loaded.listMcpDirectory(signal)
              : discoverMcpDirectory(owner.path, options.binary, signal),
          ]);
          if (
            signal.aborted ||
            owner !== selectedProject(workspacePath) ||
            state.session !== loaded
          )
            throw new Error();
          return result;
        } catch {
          throw new Error("无法读取当前项目的 MCP 工具目录。");
        } finally {
          signal.removeEventListener("abort", abort);
          if (state.mcpRead?.controller === controller) state.mcpRead = undefined;
        }
      }
      const result = read();
      state.mcpRead = { owner, session: loaded, controller, result };
      return result;
    },

    listComposerModels: discovery.listComposerModels,

    listComposerCatalog: discovery.listComposerCatalog,

    listComposerResources: discovery.listComposerResources,
    readComposerResourceTarget: discovery.readComposerResourceTarget,

    listMobileResources: (request: ComposerResourceRequest, _threadId: string) =>
      discovery.listComposerResources(request),

    getPlanModeAvailability: discovery.getPlanModeAvailability,

    async listAttachedThreads(this: void, query: AttachedThreadQuery) {
      const owner = attachedOwner(query);
      const rows = await listAttachedThreads(owner.path, query.parentThreadId, options.binary);
      if (attachedOwner(query) !== owner) throw new Error("侧聊所属会话已切换。");
      return rows;
    },
    async readAttachedThread(this: void, query: AttachedHistoryQuery) {
      const owner = attachedOwner(query);
      const turns = await readAttachedThread(
        owner.path,
        query.parentThreadId,
        query.threadId,
        options.binary,
        query.before,
        options.artifactReceipts,
      );
      if (attachedOwner(query) !== owner) throw new Error("侧聊所属会话已切换。");
      return turns;
    },
    async sendSideChat(this: void, request: SideChatRequest) {
      rejectComposerResourceHandles(request);
      const { workspacePath } = request;
      const owner = selectedProject(workspacePath);
      assertProjectRoot(owner.path);
      const send = () =>
        sideChat.send(
          { ...request, workspacePath: owner.path },
          sideConversationTools(owner, request.requestId, request.computerUse, request.text),
          (parentThreadId) => {
            attachedOwner({ workspacePath, parentThreadId });
          },
        );
      const result = await (request.requestId ? requestIds.issue(request.requestId, send) : send());
      if (!sharedSideChat && (state.windowClosed || state.current?.path !== owner.path))
        throw new Error("侧聊项目已切换。");
      return result;
    },

    async resetSideChat(
      this: void,
      {
        workspacePath,
        conversationId,
        detach,
      }: {
        workspacePath: string;
        conversationId?: string;
        detach?: true;
      },
    ) {
      selectedProject(workspacePath);
      if (detach && conversationId) await sideChat.detach(workspacePath, conversationId);
      else await sideChat.reset(workspacePath, conversationId);
    },

    openMcpResource: (source: McpSource & { index: number }) => mcp.open(source),

    closeMcpResource: (request: { workspacePath: string; handle: string }) =>
      mcp.close(request.workspacePath, request.handle),

    callMcpAppTool: (request: {
      workspacePath: string;
      handle: string;
      name: string;
      arguments: unknown;
    }) => mcp.call(request.workspacePath, request.handle, request.name, request.arguments),

    readMcpAppResource: (request: { workspacePath: string; handle: string; uri: string }) =>
      mcp.read(request.workspacePath, request.handle, request.uri),
  };
}
