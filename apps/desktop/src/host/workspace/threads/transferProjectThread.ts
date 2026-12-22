import { isDeepStrictEqual } from "node:util";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { MigrationForkBlocked, type ThreadStore } from "./store/threadStore.ts";
import { openAppServer } from "../../codex/client/appServer.ts";
import { DesktopToolError, type DesktopToolRequest } from "../../platform/toolContract.ts";
import { listCodexProjects } from "./projectExchange.ts";
import { readValidatedThread } from "../../codex/threads/projectThreads.ts";
import {
  listProjectThreads,
  matchesWorkspace,
} from "../../codex/threads/projectThreads/discovery.ts";
import { threadPolicy, verifyThreadPolicy } from "../../codex/threads/threadPolicy.ts";

type Operation = "from_codex" | "to_codex" | "share" | "between_projects";

export async function transferProjectThread(
  store: ThreadStore,
  binary: string | undefined,
  path: string,
  id: string,
  operation: Operation,
  destination: string | undefined,
  signal: AbortSignal,
  assertIdle: (path: string, id: string) => void,
  changed: (path: string) => void,
  dispatch?: Pick<DesktopToolRequest, "enableDispatchTracking" | "markDispatched">,
) {
  const releaseTracking = dispatch?.enableDispatchTracking?.();
  if (!isCodexThreadId(id)) throw new DesktopToolError("invalid_arguments");
  function source() {
    signal.throwIfAborted();
    const local = store.projectThreads(path, { forNavigation: true });
    if (
      operation !== "from_codex" &&
      local.overrides?.some((row) => row.id === id && row.archivedTitle !== undefined)
    )
      throw new DesktopToolError("thread_not_found");
    if (operation === "to_codex" || operation === "between_projects") {
      if (local.activeThreadId === id) throw new DesktopToolError("busy");
      assertIdle(path, id);
    }
    return local;
  }
  const original = source();
  if (destination) store.projectThreads(destination, { forNavigation: true });
  const server = await openAppServer({
    workspace: path,
    binary,
    signal,
    onNotification() {},
    onDisconnect() {},
  });
  try {
    const bound = original.threads.some((row) => row.id === id);
    const link = store.savedProjectSettings(path)?.codexLink;
    if (operation !== "from_codex" && link && !link.shareThreads && !bound)
      throw new DesktopToolError("thread_not_found");
    const [row] = await listProjectThreads(
      server,
      path,
      signal,
      id,
      bound,
      bound ? undefined : link?.projectId,
      operation === "from_codex",
    );
    if (!row) throw new DesktopToolError("thread_not_found");
    const title =
      original.overrides?.find((r) => r.id === id)?.title ??
      original.threads.find((r) => r.id === id)?.title ??
      row.title;
    const thread = await readValidatedThread(server, path, signal, id);
    const current = () => {
      source();
      if (!isDeepStrictEqual(store.savedProjectSettings(path)?.codexLink, link))
        throw new DesktopToolError("changed");
    };
    const markDispatched = () => {
      current();
      dispatch?.markDispatched?.();
    };
    const importDispatch = {
      enableDispatchTracking: dispatch?.enableDispatchTracking,
      markDispatched,
    };
    current();
    if (operation === "from_codex") {
      if (link && thread.projectId != null && thread.projectId !== link.projectId)
        throw new DesktopToolError("changed");
      releaseTracking?.();
      await store.importThread(path, title, async () => id, undefined, true, importDispatch);
      changed(path);
      return { workspacePath: path, threadId: id, imported: true };
    }
    async function assign(projectPath: string, threadId: string, projectId: string) {
      const official = (await listCodexProjects(server.request)).find((p) => p.id === projectId);
      if (!official || !(await matchesWorkspace(official.roots[0], projectPath)))
        throw new DesktopToolError("changed");
      current();
      if (store.savedProjectSettings(projectPath)?.codexLink?.projectId !== projectId)
        throw new DesktopToolError("changed");
      dispatch?.markDispatched?.();
      const receipt = await server.request("thread/metadata/update", { threadId, projectId });
      if (receipt?.thread?.id !== threadId || receipt.thread.projectId !== projectId)
        throw new DesktopToolError("changed");
    }
    let targetId = id;
    if (operation === "between_projects") {
      if (!destination || destination === path) throw new DesktopToolError("invalid_arguments");
      if (
        !Array.isArray(thread.turns) ||
        thread.turns.some((t: { status?: string }) => t.status === "inProgress")
      )
        throw new DesktopToolError("busy");
      releaseTracking?.();
      targetId = await store.importThread(
        destination,
        title,
        async (existing, rememberFork, beginFork) => {
          current();
          let fork = existing;
          if (!fork) {
            store.projectThreads(destination, { forNavigation: true });
            beginFork();
            fork = await verifyThreadPolicy(
              await server.request("thread/fork", {
                threadId: id,
                cwd: destination,
                ...threadPolicy(destination, "read-only"),
              }),
              destination,
              "read-only",
            );
          }
          if (!isCodexThreadId(fork) || fork === id) throw new DesktopToolError("changed");
          if (!existing) rememberFork(fork);
          const copy = await readValidatedThread(server, destination, signal, fork);
          if (!isDeepStrictEqual(thread.turns, copy.turns)) throw new DesktopToolError("changed");
          const targetLink = store.savedProjectSettings(destination)?.codexLink;
          const desired = targetLink?.shareThreads ? targetLink.projectId : null;
          if ((copy.projectId ?? null) !== desired) {
            // A fresh fork inherits the source project even when its cwd changes.
            // A resumed transfer must preserve later explicit user assignments.
            if (
              existing &&
              (store.projectThreads(destination).threads.some((r) => r.id === existing) ||
                copy.projectId !== thread.projectId)
            )
              throw new DesktopToolError("changed");
            if (desired) await assign(destination, fork, desired);
            else {
              markDispatched();
              const receipt = await server.request("thread/metadata/update", {
                threadId: fork,
                projectId: "",
              });
              if (receipt?.thread?.id !== fork || receipt.thread.projectId != null)
                throw new DesktopToolError("changed");
            }
          }
          return fork;
        },
        id,
        false,
        importDispatch,
      );
      changed(destination);
      const latest = await readValidatedThread(server, path, signal, id);
      if (!isDeepStrictEqual(thread.turns, latest.turns)) throw new DesktopToolError("changed");
      const target = store.projectThreads(destination, { forNavigation: true });
      if (
        !target.threads.some((row) => row.id === targetId) ||
        target.overrides?.some((row) => row.id === targetId && row.archivedTitle !== undefined)
      )
        throw new DesktopToolError("changed");
    } else {
      if (!link) throw new DesktopToolError("codex_project_required");
      if (thread.projectId != null && thread.projectId !== link.projectId)
        throw new DesktopToolError("changed");
      await assign(path, id, link.projectId);
      changed(path);
      if (operation === "share")
        return { workspacePath: path, threadId: id, projectId: link.projectId, shared: true };
    }
    markDispatched();
    const result = store.archiveThreads(path, [{ id, title }]);
    const sourceArchived =
      result.overrides?.some((r) => r.id === id && r.archivedTitle !== undefined) ?? false;
    changed(path);
    return {
      workspacePath: destination ?? path,
      threadId: targetId,
      sourceThreadId: id,
      sourceArchived,
    };
  } catch (error) {
    if (error instanceof MigrationForkBlocked)
      throw new DesktopToolError(
        error.reason === "unconfirmed" ? "migration_fork_unconfirmed" : "busy",
      );
    throw error;
  } finally {
    await server.close();
  }
}
