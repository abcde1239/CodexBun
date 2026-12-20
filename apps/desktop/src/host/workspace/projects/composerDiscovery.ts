import { desktopProviderStore } from "../../codex/providers/providerStore.ts";
import type {
  ComposerResourceRequest,
  ComposerResourceTarget,
  ComposerResourceTargetRequest,
} from "@shared/composer/composerResources.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import {
  fetchComposerResources,
  fetchComposerSuggestions,
  sameComposerResource,
  type createComposerResourceHandles,
} from "../../codex/resources/composerResources.ts";
import { readPluginMentionId } from "../../codex/resources/pluginMention.ts";
import { resolveHistoryBrowse } from "../../codex/threads/historyBrowse.ts";
import { readSkillDocument } from "../../codex/resources/resourceBrowse.ts";
import { discoverPlanMode } from "../../codex/turns/planMode.ts";
import { fetchComposerModels } from "../../codex/runtime/composerModels.ts";
import { readAutoReviewPrerequisites } from "../../codex/turns/autoReviewPrerequisites.ts";
import type { ThreadStore } from "../threads/store/threadStore.ts";

export function createWorkspaceDiscovery({
  binary,
  store,
  composerHandles,
  selectedProject,
  selectedTarget,
  assertProjectRoot,
  engineCwd,
}: {
  binary?: string;
  store?: ThreadStore;
  composerHandles: ReturnType<typeof createComposerResourceHandles>;
  selectedProject: (path: string) => Workspace;
  selectedTarget: (path: string) => Workspace;
  assertProjectRoot: (path: string) => void;
  engineCwd: (owner: Workspace) => string;
}) {
  let catalog:
    | {
        providerKey?: string;
        controller: AbortController;
        done: ReturnType<typeof fetchComposerModels>;
      }
    | undefined;

  // Share concurrent listings and concurrent target checks separately. Target checks
  // always use the selected engine cwd, including for user-level plugin suggestions.
  const resources = new Map<
    string,
    {
      owner: Workspace;
      controller: AbortController;
      done: ReturnType<typeof fetchComposerResources>;
    }
  >();
  const closingResources = new Set<Promise<void>>();
  function trackClose(close: Promise<void>) {
    closingResources.add(close);
    const forget = () => closingResources.delete(close);
    void close.then(forget, forget);
  }
  function assertResourceOwner(owner: Workspace) {
    if (selectedTarget(owner.path) !== owner) throw new Error();
    assertProjectRoot(engineCwd(owner));
    if (owner.kind !== "projectless") store?.projectThreads(owner.path);
  }
  async function resourceCatalog(
    owner: Workspace,
    kind: ComposerResourceRequest["kind"],
    verify: boolean,
  ) {
    assertResourceOwner(owner);
    const key = (verify ? "verify/" : "list/") + kind;
    let task = resources.get(key);
    if (task && task.owner !== owner) throw new Error();
    if (!task) {
      const controller = new AbortController();
      const done = (
        verify
          ? fetchComposerResources(
              kind,
              engineCwd(owner),
              binary,
              controller.signal,
              trackClose,
              {},
            )
          : fetchComposerSuggestions(kind, engineCwd(owner), binary, controller.signal, trackClose)
      ).finally(() => {
        if (resources.get(key)?.controller === controller) resources.delete(key);
      });
      task = { owner, controller, done };
      resources.set(key, task);
    }
    const result = await task.done;
    task.controller.signal.throwIfAborted();
    return result;
  }
  async function listComposerResources(params: ComposerResourceRequest) {
    try {
      const { workspacePath, kind } = params;
      if (kind !== "apps" && kind !== "skills" && kind !== "plugins") throw new Error();
      const owner = selectedTarget(workspacePath);
      const result = await resourceCatalog(owner, kind, false);
      assertResourceOwner(owner);
      // Keep name-only discovery compatible for hosts without registered project storage.
      if (!store) return result.list;
      return composerHandles.expose(owner.path, result);
    } catch {
      throw new Error("无法读取当前项目的资源目录。");
    }
  }
  async function readComposerResourceTarget(
    params: ComposerResourceTargetRequest,
  ): Promise<ComposerResourceTarget> {
    try {
      const { workspacePath, handle } = params;
      const owner = selectedTarget(workspacePath);
      const historical = typeof handle === "string" && handle.length === 36;
      const resolve = () =>
        historical
          ? resolveHistoryBrowse(engineCwd(owner), handle)
          : composerHandles.resolveTarget(owner.path, handle);
      const selected = resolve();
      const result = await resourceCatalog(owner, selected.kind, true);
      const assertCurrent = () => {
        assertResourceOwner(owner);
        if (!sameComposerResource(selected, resolve())) throw new Error();
      };
      assertCurrent();
      if (
        !(
          historical && selected.kind === "skills" ? (result.browseInputs ?? []) : result.inputs
        ).some((candidate) => sameComposerResource(selected, candidate))
      )
        throw new Error();
      if (selected.kind === "plugins") {
        const pluginId = readPluginMentionId(selected.path);
        if (!pluginId) throw new Error();
        return { kind: "plugin", pluginId };
      }
      const text = await readSkillDocument(selected.path);
      assertCurrent();
      return { kind: "skill", name: selected.name, markdown: text };
    } catch {
      throw new Error("无法打开所选资源，请重新选择。");
    }
  }
  async function releaseCatalog() {
    const pending = [...resources.values(), ...(catalog ? [catalog] : [])];
    for (const entry of pending) entry.controller.abort();
    await Promise.allSettled(pending.map((entry) => entry.done));
    await Promise.allSettled(closingResources);
  }

  let autoReviewDiagnostic:
    | { controller: AbortController; done: ReturnType<typeof readAutoReviewPrerequisites> }
    | undefined;

  async function releaseAutoReviewDiagnostic() {
    const diagnostic = autoReviewDiagnostic;
    if (!diagnostic) return;
    diagnostic.controller.abort();
    await diagnostic.done.catch(() => {});
  }

  async function diagnoseAutoReviewPrerequisites(params: { workspacePath: string }) {
    try {
      const workspacePath = params?.workspacePath;
      if (typeof workspacePath !== "string" || autoReviewDiagnostic) throw new Error();
      const owner = selectedProject(workspacePath);
      assertProjectRoot(owner.path);
      const controller = new AbortController();
      const done = readAutoReviewPrerequisites(owner.path, controller.signal, binary)
        .then((result) => {
          if (controller.signal.aborted || selectedProject(workspacePath) !== owner)
            throw new Error();
          assertProjectRoot(owner.path);
          return result;
        })
        .finally(() => {
          autoReviewDiagnostic = undefined;
        });
      autoReviewDiagnostic = { controller, done };
      return await done;
    } catch {
      // Even a directory assertion or transport cleanup error may contain private paths.
      throw new Error("无法检查当前项目的自动审核前提。");
    }
  }

  async function listComposerCatalog({ workspacePath }: { workspacePath: string }) {
    const owner = selectedTarget(workspacePath);
    const profile = desktopProviderStore()?.active();
    const providerKey = profile && JSON.stringify([profile.id, profile.model, profile.models]);
    if (!catalog || catalog.providerKey !== providerKey) {
      catalog?.controller.abort();
      const controller = new AbortController();
      const done = fetchComposerModels(engineCwd(owner), binary, controller.signal).finally(() => {
        if (catalog?.controller === controller) catalog = undefined;
      });
      catalog = { providerKey, controller, done };
    }
    const models = await catalog.done;
    if (selectedTarget(workspacePath) !== owner) throw new Error("项目已切换。");
    return models;
  }

  let planDiscovery: AbortController | undefined;
  async function getPlanModeAvailability({ workspacePath }: { workspacePath: string }) {
    const controller = new AbortController();
    try {
      const owner = selectedProject(workspacePath);
      assertProjectRoot(owner.path);
      planDiscovery?.abort();
      planDiscovery = controller;
      const available = await discoverPlanMode(owner.path, binary, controller.signal);
      if (!available || controller.signal.aborted || selectedProject(workspacePath) !== owner)
        return { available: false };
      assertProjectRoot(owner.path);
      return { available: true };
    } catch {
      return { available: false };
    } finally {
      if (planDiscovery === controller) planDiscovery = undefined;
    }
  }

  return {
    listComposerResources,
    readComposerResourceTarget,
    listComposerCatalog,
    listComposerModels: async (params: { workspacePath: string }) =>
      (await listComposerCatalog(params)).models,
    getPlanModeAvailability,
    diagnoseAutoReviewPrerequisites,
    releaseCatalog,
    releaseAutoReviewDiagnostic,
    abortPlanDiscovery: () => planDiscovery?.abort(),
  };
}
