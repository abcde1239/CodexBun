import type {
  Workspace,
  ThreadPeekRequest,
  ThreadPeekResponse,
} from "@shared/workspace/workspace.ts";
import type { ThreadStore } from "./store/threadStore.ts";
import {
  fetchProjectThreads,
  readProjectThreadPreview,
} from "../../codex/threads/projectThreads.ts";
import { mergeThreads, rejectArchivedRoute } from "./threadCatalog.ts";

export function createThreadPreviews({
  binary,
  boundTurn,
  selectedProject,
  scopedStore,
  isCurrent,
}: {
  binary?: string;
  boundTurn: (target: ThreadPeekRequest["owner"]) => {
    submission: object;
    owner: { threadId: string };
  };
  selectedProject: (path: string) => Workspace;
  scopedStore: (path: string) => ThreadStore;
  isCurrent: (project: Workspace) => boolean;
}) {
  let threadPeek:
    | { request: ThreadPeekRequest; controller: AbortController; done: Promise<ThreadPeekResponse> }
    | undefined;
  async function peekWorkspaceThread(request: ThreadPeekRequest): Promise<ThreadPeekResponse> {
    if (!request?.owner || typeof request.peekId !== "string" || !request.peekId.trim())
      throw new Error("会话预览请求无效。");
    const { owner: target, peekId, kind } = request;
    if (kind === "cancel") {
      const pending = threadPeek;
      const expected = pending?.request.owner;
      if (
        pending?.request.peekId === peekId &&
        expected?.workspacePath === target.workspacePath &&
        expected?.requestId === target.requestId &&
        expected?.threadId === target.threadId &&
        expected?.turnId === target.turnId
      )
        pending.controller.abort();
      return { kind: "cancel" };
    }
    if (kind !== "list" && kind !== "read") throw new Error("会话预览请求无效。");
    const { submission, owner } = boundTurn(target);
    const project = selectedProject(target.workspacePath);
    const index = scopedStore(project.path);
    const id = kind === "read" ? request.threadId : undefined;
    if (kind === "read" && (typeof id !== "string" || !id.trim() || id === owner.threadId))
      throw new Error("请选择同一项目中的其他会话。");
    if (threadPeek) throw new Error("正在结束上一次预览，请稍后重试。");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    function assertOwner() {
      signal.throwIfAborted();
      const checked = boundTurn(target);
      if (checked.submission !== submission || checked.owner !== owner || !isCurrent(project))
        throw new Error("会话预览已失效。");
      const snapshot = index.projectThreads(project.path, { forNavigation: true });
      if (snapshot.activeThreadId !== owner.threadId) throw new Error("会话预览已失效。");
      if (id !== undefined) rejectArchivedRoute(snapshot, id);
      return snapshot;
    }
    const done = Promise.resolve()
      .then(async (): Promise<ThreadPeekResponse> => {
        const snapshot = assertOwner();
        const link = index.savedProjectSettings(project.path)?.codexLink;
        function assertScope() {
          const latest = assertOwner();
          const current = index.savedProjectSettings(project.path)?.codexLink;
          if (
            current?.projectId !== link?.projectId ||
            current?.shareThreads !== link?.shareThreads
          )
            throw new Error("项目会话共享设置已更改。");
          return latest;
        }
        if (id === undefined) {
          const rows =
            link?.shareThreads === false
              ? []
              : await fetchProjectThreads(
                  project.path,
                  binary,
                  signal,
                  undefined,
                  "thread-preview",
                  false,
                  link?.projectId,
                ).catch(() => []);
          const { threads } = mergeThreads(assertScope(), rows);
          return { kind: "list", threads: threads.filter((row) => row.id !== owner.threadId) };
        }
        const bound = snapshot.threads.some((row) => row.id === id);
        if (!bound && link?.shareThreads === false) throw new Error("此项目已关闭共享会话列表。");
        const turns = await readProjectThreadPreview(
          project.path,
          binary,
          signal,
          id,
          bound,
          !bound && link ? { projectId: link.projectId } : undefined,
        );
        const latest = assertScope();
        if (bound && !latest.threads.some((row) => row.id === id))
          throw new Error("会话已不属于当前项目。");
        return { kind: "read", turns };
      })
      .catch(() => {
        throw new Error("无法预览此会话，当前对话和排队消息不受影响。");
      })
      .finally(() => {
        threadPeek = undefined;
      });
    threadPeek = { request, controller, done };
    return done;
  }

  return {
    peek: peekWorkspaceThread,
    cancel: () => threadPeek?.controller.abort(),
    settled: () => threadPeek?.done.catch(() => {}),
  };
}
