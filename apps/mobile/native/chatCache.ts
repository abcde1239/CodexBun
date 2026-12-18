import {
  computerApprovalRequestHeaders,
  isComputerApprovalReceipt,
} from "@codexbun/mobile-protocol/computerApproval";
import { fetchWithCooldown } from "./retry";
import type { Binding, DevicePermissions } from "@codexbun/mobile-protocol/pairing";
import {
  MobileCreationError,
  isPermissionMode,
  validWork,
  isMobileFileLink,
  isMobileAnsweredQuestionLine,
  isMobileMessageAttachment,
  mobileMessageAttachmentMaxCount,
  isProgress,
  sendNotDispatched,
  sendRejectionHeader,
} from "@codexbun/mobile-protocol/chats";
import { protocolHeader } from "@codexbun/mobile-protocol/pairing";
import { notificationFormatHeader } from "@codexbun/mobile-protocol/notifications";
import type {
  ChatCatalog,
  Progress,
  ChatEntry,
  ChatProject,
  ChatOptions,
  ThreadTimeline,
  ResourceKind,
  ResourceCatalog,
} from "@codexbun/mobile-protocol/chats";
import { projectsMessages } from "./messages/projects";
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly fromRelay = false,
    readonly sendNotDispatched = false,
    readonly fromPairingService = false,
  ) {
    super();
  }
}
const validEntry = (row: ChatEntry) => typeof row?.id === "string" && typeof row.name === "string";

function timeline(value: ThreadTimeline) {
  if (
    !Array.isArray(value?.lines) ||
    (value.permissionMode !== undefined && !isPermissionMode(value.permissionMode)) ||
    (value.model != null &&
      (typeof value.model.model !== "string" ||
        (value.model.effort != null && typeof value.model.effort !== "string"))) ||
    !value.lines.every((row) => {
      if (!row || !validWork(row) || typeof row.text !== "string") return false;
      if ("answeredQuestion" in row) return isMobileAnsweredQuestionLine(row);
      if ("computerApprovalReceipt" in row)
        return (
          row.role === "activity" &&
          row.kind === "tool" &&
          row.toolType === undefined &&
          isComputerApprovalReceipt(row.computerApprovalReceipt) &&
          row.status ===
            (row.computerApprovalReceipt.decision === "approved" ? "completed" : "declined")
        );
      if (row.role === "command")
        return typeof row.command === "string" && typeof row.output === "string";
      if (row.role === "activity")
        return (
          (row.toolType === undefined || (row.kind === "tool" && row.toolType === "imageView")) &&
          (row.imagePreview === undefined ||
            (row.toolType === "imageView" && isMobileFileLink(row.imagePreview)))
        );
      return (
        (row.role === "user" || row.role === "assistant") &&
        (row.attachments === undefined ||
          (Array.isArray(row.attachments) &&
            row.attachments.length <= mobileMessageAttachmentMaxCount &&
            row.attachments.every(isMobileMessageAttachment))) &&
        (row.fileLinks === undefined ||
          (Array.isArray(row.fileLinks) && row.fileLinks.every(isMobileFileLink))) &&
        (row.resourceLabels === undefined ||
          (Array.isArray(row.resourceLabels) &&
            row.resourceLabels.every(
              (label) =>
                typeof label?.name === "string" &&
                ["plugins", "apps", "skills"].includes(label.kind) &&
                (label.browseHandle === undefined || /^[0-9a-f-]{36}$/.test(label.browseHandle)) &&
                (label.presentation?.displayName === undefined ||
                  typeof label.presentation.displayName === "string"),
            )))
      );
    })
  )
    throw new Error("Invalid conversation history");
  return value;
}
export async function request<T>(
  b: Binding,
  path: string,
  body?: object,
  onDispatch?: () => void,
): Promise<T> {
  const c = new AbortController();
  const timeout = setTimeout(
    () => c.abort(),
    path === "/v1/catalog" || path.includes("/resources/") || path.endsWith("/resource-browse")
      ? 36000
      : path.endsWith("/messages") &&
          body &&
          "options" in body &&
          (body.options as ChatOptions | undefined)?.attachments?.length
        ? 60000
        : 16000,
  );
  try {
    const r = await fetchWithCooldown(
      b.origin + path,
      {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${b.token}`,
          ...(path === "/v1/notifications" && { [notificationFormatHeader]: "events" }),
          ...(path.startsWith("/v1/threads/") && computerApprovalRequestHeaders),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: c.signal,
      },
      onDispatch,
    );
    if (!r.ok) {
      const mime = r.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      const fromRelay = mime === "application/json" && r.headers.has(protocolHeader);
      if (
        [401, 403].includes(r.status) &&
        !r.headers.has(protocolHeader) &&
        !r.headers.has("x-codexbun-instance") &&
        mime === "text/html"
      )
        throw new Error("The gateway refused the request");
      throw (
        MobileCreationError.fromResponse(r) ??
        new RequestError(
          r.status,
          fromRelay,
          fromRelay &&
            (r.status === 400 || r.status === 403 || r.status === 413 || r.status === 415) &&
            r.headers.get(sendRejectionHeader) === sendNotDispatched,
          fromRelay && r.headers.has("x-codexbun-instance"),
        )
      );
    }
    return await r.json();
  } finally {
    clearTimeout(timeout);
  }
}

type SendResult =
  | { kind: "not-sent"; reason?: "route" | "validation" | "permission" }
  | { kind: "unconfirmed" }
  | { kind: "received"; progress: Progress };

export const directoryFreshness = 45000;
export const historyFreshness = 15000;
const historyDisplayAge = 120000;

class SupersededRead extends Error {
  constructor() {
    super("superseded read");
  }
}

// A cache belongs to one mounted binding. Only verified reads populate it; writes never queue.
export function createChatCache(binding: Binding) {
  const pending = new Map<string, Promise<unknown>>();
  const saved = new Map<string, { at: number; value: unknown }>();
  const sending = new Map<string, { op: string; result: Promise<SendResult> }>();
  const submittedSelections = new WeakSet<ChatOptions>();
  const preferences = new Map<string, Pick<ChatOptions, "model" | "effort">>();
  let historyExpiry: ReturnType<typeof setTimeout> | undefined;
  function expireHistory() {
    const now = Date.now();
    let next = Infinity;
    for (const [key, entry] of saved) {
      if (!key.startsWith("t:")) continue;
      const remaining = entry.at + historyDisplayAge - now;
      if (remaining <= 0) saved.delete(key);
      else next = Math.min(next, remaining);
    }
    historyExpiry =
      next === Infinity ? undefined : setTimeout(expireHistory, Math.min(next, historyDisplayAge));
  }
  let epoch = 0;
  let warmed = false;
  let warmedResources = false;
  let legacyResourcesUntil = 0;
  const invalidationListeners = new Set<() => void>();
  function clear() {
    epoch++;
    warmed = false;
    warmedResources = false;
    legacyResourcesUntil = 0;
    clearTimeout(historyExpiry);
    historyExpiry = undefined;
    saved.clear();
    pending.clear();
    preferences.clear();
    for (const listener of invalidationListeners) listener();
  }
  function peek<T>(key: string, maxAge = Infinity) {
    const entry = saved.get(key);
    return entry && Date.now() - entry.at < maxAge ? (entry.value as T) : undefined;
  }
  function load<T>(key: string, ttl: number, read: () => Promise<T>, retain = true) {
    const old = saved.get(key);
    if (old && Date.now() - old.at < ttl) {
      saved.delete(key);
      saved.set(key, old);
      return Promise.resolve(old.value as T);
    }
    const existing = pending.get(key);
    if (existing) return existing as Promise<T>;
    const version = epoch;
    const promise = read()
      .then((value) => {
        if (version !== epoch || pending.get(key) !== promise) throw new SupersededRead();
        if (!retain) return value;
        saved.delete(key);
        saved.set(key, { at: Date.now(), value });
        if (key.startsWith("t:") && historyExpiry === undefined)
          historyExpiry = setTimeout(expireHistory, historyDisplayAge);
        if (saved.size > 40) saved.delete(saved.keys().next().value!);
        return value;
      })
      .catch((error) => {
        if (version !== epoch || pending.get(key) !== promise) throw new SupersededRead();
        if (error instanceof RequestError) {
          if (error.status === 403 || error.status === 401) clear();
          if (error.status === 404) saved.delete(key);
        }
        throw error;
      })
      .finally(() => {
        if (pending.get(key) === promise) pending.delete(key);
      });
    pending.set(key, promise);
    return promise;
  }
  const threads = (id: string, ttl = directoryFreshness) =>
    load("p:" + id, ttl, async () => {
      const value = await request<{ threads: ChatEntry[] }>(
        binding,
        "/v1/projects/" + id + "/threads",
      );
      if (!Array.isArray(value?.threads) || !value.threads.every(validEntry))
        throw Error("Invalid thread list");
      return value.threads;
    });
  const history = (id: string, ttl = 0) =>
    load("t:" + id, ttl, async () => {
      const base = "/v1/threads/" + id + "/";
      try {
        return timeline(await request<ThreadTimeline>(binding, base + "timeline"));
      } catch (e) {
        if (!(e instanceof RequestError) || ![404, 405].includes(e.status)) throw e;
        return timeline(await request<ThreadTimeline>(binding, base + "history"));
      }
    }).then((value) => value.lines);
  const catalog = (ttl = 60000) =>
    load("models", ttl, async () => {
      const value = await request<ChatCatalog>(binding, "/v1/catalog");
      if (
        !Array.isArray(value?.models) ||
        !value.models.every(
          (m) =>
            typeof m?.id === "string" &&
            typeof m.label === "string" &&
            Array.isArray(m.efforts) &&
            m.efforts.every((e) => typeof e === "string"),
        )
      )
        throw Error("Invalid model list");
      return value;
    });
  async function refreshHistory(id: string) {
    const previous = pending.get("t:" + id);
    if (previous) {
      const version = epoch;
      try {
        await previous;
      } catch (error) {
        if (error instanceof SupersededRead) throw error;
      }
      if (version !== epoch) throw new Error("binding changed");
    }
    return history(id);
  }
  const projects = (ttl = directoryFreshness) =>
    load("projects", ttl, async () => {
      const value = await request<{ projects: ChatProject[]; permissions?: DevicePermissions }>(
        binding,
        "/v1/projects",
      );
      if (
        !Array.isArray(value?.projects) ||
        !value.projects.every(
          (row) => validEntry(row) && Array.isArray(row.threads) && row.threads.every(validEntry),
        )
      )
        throw Error("Invalid project list");
      return value;
    });
  const readResources = async (path: string, kind: ResourceKind) => {
    const value = await request<ResourceCatalog>(binding, path);
    if (
      !Array.isArray(value?.references) ||
      !value.references.every(
        (item) =>
          item?.kind === kind &&
          typeof item.name === "string" &&
          typeof item.handle === "string" &&
          (item.presentation?.displayName === undefined ||
            typeof item.presentation.displayName === "string"),
      )
    )
      throw Error("Invalid resource directory");
    return value;
  };
  async function resources(thread: string | undefined, kind: ResourceKind, ttl = 30000) {
    const version = epoch;
    if (!ttl || Date.now() >= legacyResourcesUntil) {
      try {
        return await load("resources:" + kind, ttl, () =>
          readResources("/v1/resources/" + kind, kind),
        );
      } catch (error) {
        if (
          version !== epoch ||
          !(error instanceof RequestError) ||
          ![404, 405].includes(error.status)
        )
          throw error;
        legacyResourcesUntil = Date.now() + 60000;
      }
    }
    // Older hosts issue project-scoped handles. Keep those isolated from the global directory.
    if (!thread) throw new Error("Host requires a conversation for resource discovery");
    return load("legacy-resources:" + thread + ":" + kind, ttl, () =>
      readResources("/v1/threads/" + thread + "/resources/" + kind, kind),
    );
  }
  return {
    projects,
    pendingSend: (thread: string) => sending.get(thread),
    submit(
      thread: string,
      op: string,
      text: string,
      options: ChatOptions,
      persist: () => Promise<void>,
      onDispatch?: () => void,
    ) {
      if (sending.has(thread)) throw new Error(projectsMessages.sendInProgress);
      const version = epoch;
      const result = Promise.resolve()
        .then(async (): Promise<SendResult> => {
          let dispatched = false;
          try {
            if (version !== epoch) return { kind: "not-sent" };
            await persist();
            if (version !== epoch) return { kind: "not-sent" };
            const progress = await request<Progress>(
              binding,
              `/v1/threads/${thread}/messages`,
              { op, text, options },
              () => {
                dispatched = true;
                onDispatch?.();
              },
            );
            if (!isProgress(progress)) throw new Error("Invalid send receipt");
            return { kind: "received", progress };
          } catch (error) {
            if (dispatched && error instanceof RequestError) {
              if (error.sendNotDispatched)
                return {
                  kind: "not-sent",
                  reason: error.status === 403 ? "permission" : "validation",
                };
              // A marked route miss precedes the relay's desktop bridge call.
              if (error.fromRelay && error.status === 404)
                return { kind: "not-sent", reason: "route" };
            }
            return { kind: dispatched ? "unconfirmed" : "not-sent" };
          }
        })
        .finally(() => {
          if (sending.get(thread)?.op === op) sending.delete(thread);
        });
      sending.set(thread, { op, result });
      return result;
    },
    async readThread(project: string, id: string, ttl: number, afterTurn: boolean) {
      const version = epoch;
      try {
        return afterTurn ? await refreshHistory(id) : await history(id, ttl);
      } catch (error) {
        // A restarted relay reissues the same per-device share after an authorized directory read.
        if (!(error instanceof RequestError) || error.status !== 404 || version !== epoch)
          throw error;
        const directory = await projects(0);
        const owner = directory.projects.find((row) => row.id === project);
        if (!owner) throw error;
        const shared = await threads(project, 0).catch((reason: unknown) => {
          if (reason instanceof RequestError && [404, 405].includes(reason.status))
            return owner.threads;
          throw reason;
        });
        if (!shared.some((row) => row.id === id)) throw error;
        return history(id);
      }
    },
    invalidateProjects() {
      pending.delete("projects");
      saved.delete("projects");
    },
    threads,
    cachedProject: (id: string) =>
      peek<{ projects: ChatProject[] }>("projects")?.projects.find((project) => project.id === id),
    forgetHistory(entries: ChatEntry[]) {
      for (const { id } of entries) {
        for (const key of pending.keys())
          if (key.startsWith("older:" + JSON.stringify(id) + ":")) pending.delete(key);
        pending.delete("t:" + id);
        saved.delete("t:" + id);
      }
    },
    history,
    refreshHistory,
    invalidateThreads(id: string) {
      pending.delete("p:" + id);
      saved.delete("p:" + id);
    },
    catalog,
    clear,
    preferences,
    markSelectionSubmitted(selection: ChatOptions) {
      submittedSelections.add(selection);
    },
    // Never consume a newer unsent choice when an earlier turn finishes.
    reconcileSelection(id: string, confirmed: ThreadTimeline["model"]) {
      const selection = preferences.get(id);
      if (
        !confirmed ||
        !selection ||
        !submittedSelections.has(selection) ||
        (selection.model && selection.model !== confirmed.model) ||
        (selection.effort && selection.effort !== confirmed.effort)
      )
        return;
      preferences.delete(id);
      return selection;
    },
    resources,
    resourceEpoch: () => epoch,
    subscribeResourceInvalidation(this: void, listener: () => void) {
      invalidationListeners.add(listener);
      return () => {
        invalidationListeners.delete(listener);
      };
    },
    async warmResources() {
      if (warmedResources) return;
      warmedResources = true;
      await Promise.allSettled(
        (["plugins", "skills", "apps"] as const).map((kind) => resources(undefined, kind)),
      );
    },
    async warmDirectories(rows: ChatProject[], seed: { project?: string; thread?: string }) {
      if (warmed || !rows.length) return;
      warmed = true;
      const version = epoch;
      const recent = rows.find((row) => row.id === seed.project);
      const candidates = recent ? [recent, ...rows.filter((row) => row !== recent)] : rows;
      // Keep speculative reads bounded, and let foreground calls join them by key.
      const leading = candidates.slice(0, 4);
      await Promise.all(
        [0, 1].map(async (lane) => {
          for (let index = lane; index < leading.length; index += 2) {
            if (version !== epoch) return;
            const project = leading[index];
            const entries = await threads(project.id).catch(() => []);
            if (version !== epoch) return;
            const last = project === recent && entries.find((row) => row.id === seed.thread);
            const target = last || entries[0];
            if (target) await history(target.id, historyFreshness).catch(() => {});
          }
        }),
      );
    },
    async warmProjectHistory(entries: ChatEntry[], isCurrent: () => boolean) {
      const version = epoch;
      for (const entry of entries.slice(0, 2)) {
        if (version !== epoch || !isCurrent()) return;
        await history(entry.id, historyFreshness).catch(() => {});
      }
    },
    cachedPermission: (id: string) =>
      peek<ThreadTimeline>("t:" + id, historyDisplayAge)?.permissionMode,
    // Share in-flight pages only. Older payloads must not evict recent chats from the LRU.
    olderHistory: (id: string, before: string) =>
      load(
        "older:" + JSON.stringify(id) + ":" + before,
        0,
        () =>
          request<ThreadTimeline>(
            binding,
            "/v1/threads/" + id + "/timeline?before=" + encodeURIComponent(before),
          ).then(timeline),
        false,
      ),
    cachedBefore: (id: string) => peek<ThreadTimeline>("t:" + id, historyDisplayAge)?.before,
    cachedThreads: (id: string) => peek<ChatEntry[]>("p:" + id),
    cachedHistory: (id: string) => peek<ThreadTimeline>("t:" + id, historyDisplayAge)?.lines,
    cachedModel: (id: string) => peek<ThreadTimeline>("t:" + id, historyDisplayAge)?.model,
  };
}
export type ChatCache = ReturnType<typeof createChatCache>;
