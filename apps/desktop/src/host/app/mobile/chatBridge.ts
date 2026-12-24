import {
  preferredComputerApprovalVersion,
  type ComputerApprovalWireVersion,
} from "@codexbun/mobile-protocol/computerApproval";
import {
  registerMobileExecutionTrace,
  type ExecutionObserver,
} from "../../orchestration/execution/observation.ts";
import {
  childTaskBatchSize,
  type ChildTask,
  type ChildTasksRequest,
} from "@shared/conversation/childThreadStatus.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { projectCollaborators } from "./collaborators.ts";
import { createProgressStreams } from "./progressStreams.ts";
import { fingerprint, operationReceipts } from "./operationReceipts.ts";
import { messageFileDestinations } from "@codexbun/presentation/markdown";
import { projectMarkdownTarget } from "@codexbun/presentation/projectFileLink";
import { serializableResourceReference } from "@codexbun/presentation/resources";
import { readStagedDocument } from "../../codex/turns/stagedDocument.ts";
import { isProjectFileLabel, readProjectFilePreview } from "../../platform/files/projectFiles.ts";
import {
  isChatSubmission,
  isChatOptions,
  isFileSearchQuery,
  isMobileChatImageMimeType,
  isOp,
  isPermissionMode,
  projectComputerApprovalProgress,
  isPrompt,
  isResourceBrowseRequest,
  isTurnControl,
  MobileCreationError,
  type ChatOptions,
  type MobileModel,
  type MobileFileLink,
  type MobileFileSearchResult,
  type Progress,
  type ResourceCatalog,
  type ThreadTimeline,
  type TimelineLine,
} from "@codexbun/mobile-protocol/chats";
import type {
  ComposerResourceList,
  ComposerResourceRequest,
} from "@shared/composer/composerResources.ts";
import { imageViewTargets, MobileTranscript } from "./transcript.ts";
import {
  updateActivity,
  pruneActivity,
  activityStatus,
  type Activity,
} from "@shared/conversation/liveActivity.ts";
import { isArchived } from "../../workspace/threads/store/catalog.ts";
import { responseFeed } from "./responseFeed.ts";
import { mobileApprovals, type ApprovalHost } from "./approvals.ts";
import { mobileQuestions, type QuestionHost } from "./questions.ts";
import { turnErrorStatus } from "@shared/conversation/conversation.ts";
import type {
  DesktopConversationEvent,
  InterruptTurn,
  SteerTurn,
  RestoredTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import { validateFileAttachments } from "@shared/composer/attachmentInput.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import type { ThreadStore } from "../../workspace/threads/store/threadStore.ts";
import {
  readProjectThreadHistory,
  readProjectTurnOutcome,
} from "../../codex/threads/projectThreads.ts";
import { rejectArchivedRoute } from "../../workspace/threads/threadCatalog.ts";
import { projectFileIndex } from "../../tools/files/projectIndex.ts";
import { browseComposerResource } from "../../codex/resources/resourceBrowse.ts";
import {
  sameComposerResource,
  type ComposerResourceInput,
} from "../../codex/resources/composerResources.ts";

import {
  findTimelineAttachment,
  loadedTimelineDuration,
  recentText,
  timelinePage,
} from "./historyTimeline.ts";
import { terminalConflict } from "../../orchestration/execution/mobileReplay.ts";
import type { ReadLoadedExecution } from "../../orchestration/execution/executionRecord.ts";
import { mobileAttachmentPreviews } from "./attachmentPreviews.ts";

import { mobileChatDirectory, type MobileChatRoute as Route } from "./chatDirectory.ts";
export { IncompleteDirectory } from "./chatDirectory.ts";
const projectImageExtension = /\.(?:png|jpe?g|webp|gif|bmp)$/i;

function mobileCatalog(catalog: ComposerResourceList): ResourceCatalog {
  return {
    references: (catalog.references ?? []).map(serializableResourceReference),
    inlineReferences: true,
    partial: catalog.partial,
  };
}

type Host = ApprovalHost &
  QuestionHost & {
    readMobileChildren?(request: ChildTasksRequest, signal: AbortSignal): Promise<ChildTask[]>;
    readCollaborators?(
      workspacePath: string,
      parentThreadId: string,
    ): import("@shared/conversation/externalAgents.ts").AgentRow[];
    attachmentDirectory?: string;
    fileIndexDirectory?: string;
    fullAccessAvailable?: () => boolean;
    readLoadedExecution?: ReadLoadedExecution;
    interruptTurn?(target: InterruptTurn): Promise<unknown>;
    steerTurn?(target: SteerTurn, mobileControlId?: string): Promise<unknown>;
    getMobileThreads?(
      path: string,
      repair?: boolean,
    ): Promise<{ threads: { id: string; title: string }[]; partialReason?: string }>;
    readThreadPermission?(path: string, thread: string): Promise<ChatOptions["permissionMode"]>;
    listGlobalMobileResources?(
      kind: ComposerResourceRequest["kind"],
    ): Promise<ComposerResourceList>;
    listMobileResources?(
      args: ComposerResourceRequest,
      threadId: string,
    ): Promise<ComposerResourceList>;
    resolveMobileBrowse?(path: string, handle: string): ComposerResourceInput;
    getProjectThreads(args: {
      workspacePath: string;
    }): Promise<{ threads: { id: string; title: string }[] }>;

    submitMessage(input: SubmitMessage, origin: "mobile", commit?: () => Promise<void>): unknown;
  };
export function chatBridge(
  host: Host,
  store: Pick<ThreadStore, "projectThreads" | "savedPaths">,
  announce: (m: DesktopConversationEvent) => void,
  binary?: string,
  read = readProjectThreadHistory,
  loadModels?: () => Promise<MobileModel[]>,
  creation?: ReturnType<typeof import("./creation.ts").mobileCreation>,
  catalogChanged?: (path: string, scope?: "threads") => void,
  receiptPath = ":memory:",
  notificationPreferences?: () => import("@shared/app/notifications.ts").DesktopNotificationPreferences,
  desktopFocused = () => false,
  browseResource = browseComposerResource,
) {
  let activities: Activity[] = [];
  const childReaders = new Set<Route>();
  const responses = responseFeed(store, notificationPreferences);
  const questions = mobileQuestions(host);
  let models: MobileModel[] = [];
  let modelTime = 0;
  let loading: Promise<MobileModel[]> | undefined;
  const globalResources = new Map<
    ComposerResourceRequest["kind"],
    Promise<ReturnType<typeof mobileCatalog>>
  >();
  const readers = new Set<Route>();
  // Phone cursors are route-scoped receipts, never App Server cursors. A line offset can
  // resume inside a single large engine page without advancing to the next page.
  const editPages = new Map<string, string>();
  const timelineCursors = new Map<
    string,
    { route: string; before?: string; offset?: string; last: string }
  >();
  const receipts = operationReceipts(receiptPath);
  const attachmentPreviews = mobileAttachmentPreviews((...parts) => receipts.identity(...parts));
  const owner = new AbortController();
  let fileIndex: ReturnType<typeof projectFileIndex> | undefined;
  let pendingFileSearches = 0;
  const approvals = mobileApprovals(host, owner.signal);
  const directory = mobileChatDirectory({
    store,
    identity: (...parts) => receipts.identity(...parts),
    loadThreads: (path, repair) =>
      host.getMobileThreads?.(path, repair) ?? host.getProjectThreads({ workspacePath: path }),
    sideApprovalThreads: (path) => approvals.sideApprovalThreads(path),
  });
  function assertRoute(route: string, r: Route) {
    owner.signal.throwIfAborted();
    if (directory.route(route) !== r || !store.savedPaths().includes(r.path))
      throw Error("rejected");
    rejectArchivedRoute(store.projectThreads(r.path), r.id);
  }
  async function withRecoveryReader<T>(r: Route, read: () => Promise<T>) {
    if (readers.size >= 4 || readers.has(r)) throw Error("busy");
    readers.add(r);
    try {
      return await read();
    } finally {
      readers.delete(r);
    }
  }
  const historyLinks = new Map<
    string,
    { route: string; input: ComposerResourceInput; expires: number }
  >();
  function historyLink(route: string, input: ComposerResourceInput) {
    const handle = receipts.identity("resource-history", route, input.kind, input.name, input.path);
    const now = Date.now();
    for (const [key, entry] of historyLinks) if (entry.expires <= now) historyLinks.delete(key);
    const previous = historyLinks.get(handle);
    if (!previous) historyLinks.set(handle, { route, input, expires: now + 15 * 60_000 });
    while (historyLinks.size > 1024) historyLinks.delete(historyLinks.keys().next().value!);
    return handle;
  }
  const fullAccessAvailable = () => host.fullAccessAvailable?.() ?? true;
  function effectivePermission(saved: ChatOptions["permissionMode"]) {
    return saved === "full-access" && !fullAccessAvailable() ? "read-only" : saved;
  }
  function withFileLinks(route: string, path: string, row: TimelineLine): TimelineLine {
    if (row.role === "activity" && row.toolType === "imageView" && row.status === "completed") {
      const source = imageViewTargets.get(row);
      if (!source || source.length > 2048 || /\p{Cs}/u.test(source)) return row;
      const { path: relative } = projectMarkdownTarget(
        source.replaceAll("%", "%25").replaceAll("#", "%23").replaceAll("?", "%3F"),
        path,
      );
      if (!relative || !isProjectFileLabel(relative) || !projectImageExtension.test(relative))
        return row;
      const href = relative.split("/").map(encodeURIComponent).join("/");
      if (href.length > 2048) return row;
      return {
        ...row,
        imagePreview: { href, ticket: receipts.identity("linked-file", route, href) },
      };
    }
    if (row.role !== "assistant" || !/[./\\[]/.test(row.text)) return row;
    const fileLinks: MobileFileLink[] = [];
    let destinations;
    try {
      destinations = messageFileDestinations(row.text);
    } catch {
      return row;
    }
    for (const href of new Set([...destinations.links, ...destinations.images])) {
      if (href.length > 2048) continue;
      const { path: relative } = projectMarkdownTarget(href, path);
      if (!relative || !isProjectFileLabel(relative)) continue;
      const image = destinations.images.has(href) && projectImageExtension.test(relative);
      if (!image && !destinations.links.has(href)) continue;
      fileLinks.push({
        href,
        ticket: receipts.identity(image ? "linked-image" : "linked-file", route, href),
        ...(image && { image: true }),
      });
    }
    return fileLinks.length
      ? { ...row, fileLinks, ...(row.work?.fold && { work: undefined }) }
      : row;
  }
  function outgoingProgress(progress: Progress, route: string, path: string): Progress {
    if (!progress.timeline) return progress;
    return {
      ...progress,
      timeline: progress.timeline.map((row) => withFileLinks(route, path, row)),
    };
  }
  type Operation = {
    route: string;
    path: string;
    thread: string;
    signature: string;
    transcript?: MobileTranscript;
    value: Progress;
    turn?: string;
    conflict?: true;
    executionTrace?: { traceKey: number; observe: ExecutionObserver };
    mode: NonNullable<ChatOptions["permissionMode"]>;
    controls?: Map<string, { signature: string; result: Promise<{ accepted: true }> }>;
  };
  const operations = new Map<string, Operation>();
  const terminal = new Map<string, Operation>();
  function retainTerminal(requestId: string, item: Operation) {
    delete item.value.pendingQuestions;
    delete item.value.controlMode;
    delete item.controls;
    delete item.transcript;
    if (item.conflict || !item.turn || item.value.status !== "unknown") delete item.executionTrace;
    operations.delete(requestId);
    if (owner.signal.aborted) return;
    terminal.set(requestId, item);
    if (terminal.size > 256) terminal.delete(terminal.keys().next().value!);
  }
  function lookup(
    op: string,
  ): (Pick<Operation, "route" | "signature" | "value"> & { recoverTurn?: string }) | undefined {
    const cached = operations.get(op) ?? terminal.get(op);
    // An engine disconnect ends live delivery, not necessarily the accepted turn.
    if (cached?.value.status === "unknown" && cached.turn && !cached.conflict)
      return { ...cached, recoverTurn: cached.turn };
    if (cached) return cached;
    const saved = receipts.get(op);
    if (saved?.route.startsWith("create") || !saved) return;
    const rejection = saved.status === "failed" ? saved.result : null;
    const value: Progress = {
      status: saved.status === "pending" ? "unknown" : saved.status,
      reply: "",
      ...((rejection === "submission-rejected" || rejection === "permission-changed") && {
        submissionRejected: true,
      }),
      ...(rejection === "permission-changed" && { failureReason: rejection }),
    };
    if (saved.turnId && !value.submissionRejected) value.turnAccepted = true;
    return {
      route: saved.route,
      signature: saved.signature,
      value,
      ...(value.status === "unknown" &&
        saved.turnId &&
        saved.result !== "terminal-conflict" && { recoverTurn: saved.turnId }),
    };
  }
  const recovering = new Map<string, Promise<Progress>>();
  function recoverProgress(op: string, route: string, r: Route, turnId: string) {
    const pending = recovering.get(op);
    if (pending) return pending;
    const originalTrace = terminal.get(op)?.executionTrace;
    const result = withRecoveryReader(r, async (): Promise<Progress> => {
      const cat = store.projectThreads(r.path);
      const parents = cat.threads.map((t) => t.id);
      const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(5000)]);
      const outcome = await readProjectTurnOutcome(
        r.path,
        binary,
        signal,
        r.id,
        turnId,
        parents.includes(r.id),
        parents,
      ).catch(() => "unknown" as const);
      assertRoute(route, r);
      const cached = terminal.get(op);
      if (outcome === "completed" || outcome === "interrupted" || outcome === "failed") {
        // No correlation from a restored receipt or a replaced/evicted live operation.
        const trace =
          originalTrace &&
          cached?.executionTrace === originalTrace &&
          cached.value.status === "unknown" &&
          cached.route === route &&
          cached.path === r.path &&
          cached.thread === r.id &&
          cached.turn === turnId
            ? originalTrace
            : undefined;
        if (cached) {
          cached.value.status = outcome;
          delete cached.executionTrace;
        }
        try {
          receipts.recover(op, outcome);
        } catch {
          console.warn("Could not persist recovered mobile operation status.");
        }
        try {
          // This observer belongs to the original consent generation, never to this poll.
          trace?.observe({
            kind: "reconciled",
            origin: "mobile",
            traceKey: trace.traceKey,
            outcome,
          });
        } catch {
          // Diagnostics must not change the recovered response.
        }
      }
      return outgoingProgress(
        {
          reply: "",
          ...cached?.value,
          status: outcome === "running" ? "pending" : outcome,
          turnAccepted: true,
        },
        route,
        r.path,
      );
    }).finally(() => recovering.delete(op));
    recovering.set(op, result);
    return result;
  }
  const streams = createProgressStreams();
  function stream(
    route: unknown,
    op: unknown,
    signal: AbortSignal,
    version?: ComputerApprovalWireVersion,
  ) {
    const item = isOp(op) && lookup(op);
    if (!item || item.route !== route || typeof op !== "string") throw Error();
    const r = directory.route(item.route);
    if (!r || r.approvalOnly) throw Error("rejected");
    const check = () => assertRoute(item.route, r);
    check();
    if (item.recoverTurn) {
      const turn = item.recoverTurn;
      let cancelled = false;
      // A disconnected or restarted host does not own the running turn's event stream. Return a
      // bounded snapshot so the relay can fall back to polling if it is still live.
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              signal.throwIfAborted();
              const value = await recoverProgress(op, item.route, r, turn);
              if (cancelled) return;
              signal.throwIfAborted();
              check();
              const frame = projectComputerApprovalProgress(value, version);
              controller.enqueue(new TextEncoder().encode(JSON.stringify(frame) + "\n"));
              controller.close();
            } catch (error) {
              if (!cancelled) controller.error(error);
            }
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } },
      );
    }
    return streams.subscribe(
      op,
      signal,
      () => item.value.status === "pending",
      check,
      () =>
        projectComputerApprovalProgress(outgoingProgress(item.value, item.route, r.path), version),
    );
  }
  const creations = new Map<
    string,
    { signature: string; result: Promise<unknown>; finished: boolean }
  >();
  function editKey(route: string, turn: RestoredTurn, last: string) {
    if (
      !turn.editablePrompt ||
      !isPrompt(turn.prompt) ||
      turn.status === "unknown" ||
      turn.imageCount ||
      turn.imageAttachments?.length ||
      turn.fileAttachments?.length ||
      turn.resourceLabels?.length
    )
      return;
    return receipts.identity("edit", route, turn.turnId, last, turn.prompt);
  }
  const attachmentPages = new Map<string, string | undefined>();
  const attachmentReads = new Map<
    string,
    { turns: Promise<RestoredTurn[]>; deadline: number; waiters: number }
  >();
  async function recoverAttachment(route: string, r: Route, href: string, parents: string[]) {
    const hint = JSON.stringify([route, href]);
    const page = attachmentPages.has(hint)
      ? { before: attachmentPages.get(hint), limit: 4 as const }
      : undefined;
    const key = JSON.stringify([route, page]);
    let snapshot = attachmentReads.get(key);
    if (!snapshot) {
      const deadline = performance.now() + 8000;
      const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(8000)]);
      const turns = withRecoveryReader(r, () =>
        read(
          r.path,
          binary,
          signal,
          r.id,
          parents.includes(r.id),
          parents,
          undefined,
          undefined,
          undefined,
          page,
        ),
      );
      snapshot = { turns, deadline, waiters: 0 };
      attachmentReads.set(key, snapshot);
    }
    // A timeline can request several thumbnails at once. Share the engine read,
    // then validate the route and match each ticket against the same snapshot.
    if (snapshot.waiters >= 8) throw Error("busy");
    snapshot.waiters++;
    try {
      const turns = await snapshot.turns;
      assertRoute(route, r);
      const preview = findTimelineAttachment(
        turns,
        r.id,
        snapshot.deadline,
        (attachment, content) => attachmentPreviews.match(route, href, attachment, content),
      );
      if (!preview) throw Error("rejected");
      return preview;
    } finally {
      if (!--snapshot.waiters) attachmentReads.delete(key);
    }
  }
  async function dispatch(
    input: {
      options?: unknown;
      action?: unknown;
      route?: unknown;
      op?: unknown;
      text?: unknown;
      computerApprovalVersion?: unknown;
      computerApprovalSessionVersion?: unknown;
    },
    commit?: () => Promise<void>,
    onReplay?: () => void,
    diagnostics?: { observe: ExecutionObserver; onTrace: (traceKey: number) => void },
  ) {
    owner.signal.throwIfAborted();
    if (input.action === "createProject" || input.action === "createThread") {
      if (!creation || typeof input.text !== "string" || !isOp(input.op)) throw Error();
      const { op, text: name, action } = input;
      const signature = fingerprint([action, input.route, name]);
      const prior = creations.get(op);
      if (prior) {
        if (prior.signature !== signature) throw Error();
        return prior.result;
      }
      if (creations.size >= 256) {
        const oldest = [...creations].find(([, v]) => v.finished);
        if (!oldest) throw Error();
        creations.delete(oldest[0]);
      }
      const saved = receipts.get(op);
      if (saved && (saved.route !== action || saved.signature !== signature)) throw Error();
      const create = async () => {
        const rows = directory.directory();
        if (action === "createProject") {
          if (saved) {
            const row = rows.find((r) => r.id === saved.result);
            if (!row) throw Error("Project creation outcome unconfirmed");
            return row;
          }
          try {
            if (commit) await commit();
          } catch {
            throw new MobileCreationError("not-started");
          }
          receipts.reserve(op, action, signature);
          const path = creation.project(name);
          const row = directory.directory().find((r) => r.id === directory.projectId(path));
          if (!row) throw Error();
          receipts.update(op, "completed", row.id);
          catalogChanged?.(path);
          return row;
        }
        const project = input.route;
        const path = directory.projectPath(project);
        if (!path || typeof project !== "string") {
          if (saved) throw Error("Project unavailable");
          throw new MobileCreationError("not-started");
        }
        if (saved && !saved.result) throw Error("Thread creation outcome unconfirmed");
        if (saved?.status === "completed") {
          const entries = await directory.listThreads(project);
          const row = entries.find(
            (e) => e.id === receipts.identity("thread", project, saved.result!),
          );
          if (!row) throw Error();
          return row;
        }
        if (!saved) receipts.reserve(op, action, signature);
        const id = await creation.thread(
          path,
          name,
          (id) => receipts.update(op, "pending", id),
          saved?.result ?? undefined,
          commit,
        );
        receipts.update(op, "completed", id);
        const entry = directory.registerThread(path, project, id, name);
        catalogChanged?.(path, "threads");
        return entry;
      };
      const entry = { signature, result: create(), finished: false };
      creations.set(op, entry);
      try {
        const result = await entry.result;
        creations.delete(op);
        return result;
      } catch (error) {
        if (error instanceof MobileCreationError && !saved) {
          receipts.release(op);
          creations.delete(op);
        } else if (receipts.get(op)?.result) {
          // Registration can resume using the verified engine ID.
          creations.delete(op);
          throw new Error("Creation outcome unconfirmed");
        }
        throw error;
      } finally {
        entry.finished = true;
      }
    }
    if (input.action === "fullAccessAvailable") return fullAccessAvailable();
    if (input.action === "attachmentsAvailable") return true;
    if (input.action === "models") {
      if (!loadModels) throw Error();
      if (Date.now() - modelTime < 30000) return models;
      loading ??= loadModels()
        .then((rows) => {
          modelTime = Date.now();
          return (models = rows.map(({ id, label, efforts, defaultEffort }) => ({
            id,
            label,
            efforts,
            ...(defaultEffort && efforts.includes(defaultEffort) ? { defaultEffort } : {}),
          })));
        })
        .finally(() => {
          loading = undefined;
        });
      return loading;
    }
    if (input.action === "resources" && input.route === undefined) {
      const kind = input.text;
      if (
        !host.listGlobalMobileResources ||
        (kind !== "skills" && kind !== "apps" && kind !== "plugins")
      )
        throw Error();
      let pending = globalResources.get(kind);
      if (!pending) {
        pending = host
          .listGlobalMobileResources(kind)
          .then(mobileCatalog)
          .finally(() => globalResources.delete(kind));
        globalResources.set(kind, pending);
      }
      return pending;
    }
    if (input.action === "notifications") return responses.snapshot(input.text === "events");
    if (input.action === "projects") {
      activities = pruneActivity(activities, Date.now());
      const requests = approvals.delegationRequests();
      return directory.directory().map((project) => {
        const rows = activities.filter((row) => directory.projectId(row.path) === project.id);
        const reviews = requests.filter((row) => directory.projectId(row.path) === project.id);
        if (!rows.length && !reviews.length) return project;
        try {
          const catalog = store.projectThreads((rows[0] ?? reviews[0]).path);
          const visible = rows.flatMap((row) => {
            const thread = catalog.threads.find((t) => t.id === row.thread);
            if (!thread || isArchived(catalog, row.thread)) return [];
            return [
              {
                id: receipts.identity("thread", project.id, row.thread),
                name: thread.title,
                status: activityStatus(row),
                at: row.at,
              },
            ];
          });
          for (const review of reviews) {
            const thread = catalog.threads.find((t) => t.id === review.thread);
            if (!thread || isArchived(catalog, review.thread)) continue;
            const id = receipts.identity("thread", project.id, review.thread);
            const existing = visible.find((row) => row.id === id);
            if (existing) {
              existing.status = "approval";
              existing.at = Math.max(review.at, existing.at);
            } else visible.push({ id, name: thread.title, status: "approval", at: review.at });
          }
          return visible.length ? { ...project, activities: visible } : project;
        } catch {
          return project;
        }
      });
    }
    if (input.action === "threads") return directory.listThreads(input.route);
    const route = input.route;
    if (typeof route !== "string") throw Error("rejected");
    const r = directory.route(route);
    if (!r || !store.savedPaths().includes(r.path)) throw new Error("rejected");
    if (r.approvalOnly) {
      if (input.action === "timeline" || input.action === "history") return { lines: [] };
      if (input.action !== "approvals" && input.action !== "decideApproval")
        throw Error("rejected");
    }
    if (input.action === "fileSearch") {
      if (!host.fileIndexDirectory || !isFileSearchQuery(input.text)) throw Error("rejected");
      assertRoute(route, r);
      if (pendingFileSearches >= 4) throw Error("busy");
      pendingFileSearches++;
      try {
        fileIndex ??= projectFileIndex(host.fileIndexDirectory, owner.signal);
        const { matches } = await fileIndex.suggest(r.path, input.text.trim());
        assertRoute(route, r);
        return {
          paths: matches
            .map(({ path }) => path)
            .filter(isProjectFileLabel)
            .slice(0, 12),
        } satisfies MobileFileSearchResult;
      } finally {
        pendingFileSearches--;
      }
    }
    if (input.action === "questions" || input.action === "answerQuestion") {
      assertRoute(route, r);
      if (input.action === "questions") return questions.list(r.path, r.id, input.text);
      return questions.answer(
        r.path,
        r.id,
        { id: input.op, answers: input.text },
        () => assertRoute(route, r),
        commit,
      );
    }
    const cat = store.projectThreads(r.path);
    rejectArchivedRoute(cat, r.id);
    if (input.action === "collaborators") {
      const childIds = pruneActivity(activities, Date.now())
        .filter(
          (row) =>
            row.path === r.path &&
            row.childOf === r.id &&
            isCodexThreadId(row.thread) &&
            !isArchived(cat, row.thread),
        )
        .slice(0, childTaskBatchSize)
        .map((row) => row.thread);
      let children: ChildTask[] = [];
      if (childIds.length && host.readMobileChildren) {
        if (childReaders.has(r) || childReaders.size >= 2) throw Error("busy");
        childReaders.add(r);
        try {
          const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(4000)]);
          children = await host.readMobileChildren(
            { workspacePath: r.path, parentThreadId: r.id, childIds },
            signal,
          );
          signal.throwIfAborted();
        } catch {
          // No live parent connection: retain only an unknown state, never a stale answer.
          children = [];
        } finally {
          childReaders.delete(r);
        }
      }
      assertRoute(route, r);
      const current = store.projectThreads(r.path);
      const visible = childIds
        .filter((id) => !isArchived(current, id))
        .map(
          (id) => children.find((child) => child.id === id) ?? { id, state: "unknown" as const },
        );
      return projectCollaborators(host.readCollaborators?.(r.path, r.id) ?? [], visible);
    }
    const commitRoute =
      commit &&
      (async () => {
        await commit();
        assertRoute(String(input.route), r);
      });
    if (input.action === "control") {
      const control = input.text;
      if (!isOp(input.op) || !isTurnControl(control)) throw Error();
      const item = operations.get(input.op);
      if (!item?.turn || item.route !== input.route || item.mode !== control.mode) throw Error();
      const target = {
        workspacePath: r.path,
        threadId: r.id,
        turnId: item.turn,
        requestId: input.op,
      };
      const signature = fingerprint([control.action, control.action === "steer" && control.text]);
      const actions = (item.controls ??= new Map());
      const prior = actions.get(control.id);
      if (prior) {
        if (prior.signature !== signature) throw Error();
        return prior.result;
      }
      if (actions.size >= 256) throw Error();
      const operationId = input.op;
      const apply = async () => {
        try {
          await commitRoute?.();
          owner.signal.throwIfAborted();
          if (operations.get(operationId) !== item || item.turn !== target.turnId) throw Error();
        } catch (error) {
          // Only pre-dispatch failures are safe to retry. A lost host reply is not.
          actions.delete(control.id);
          throw error;
        }
        if (control.action === "interrupt" && host.interruptTurn) await host.interruptTurn(target);
        else if (control.action === "steer" && host.steerTurn)
          await host.steerTurn({ ...target, text: control.text }, control.id);
        else throw Error();
        return { accepted: true as const };
      };
      const result = apply();
      actions.set(control.id, { signature, result });
      return result;
    }
    if (input.action === "approvals" || input.action === "decideApproval") {
      const version = preferredComputerApprovalVersion(
        input.computerApprovalVersion,
        input.computerApprovalSessionVersion,
      );
      if (input.action === "approvals") return approvals.list(r.path, r.id, version);
      await commitRoute?.();
      return approvals.decide(r.path, r.id, input.op, input.text, version);
    }
    if (input.action === "resourceBrowse") {
      if (!isResourceBrowseRequest(input.text)) throw Error();
      const route = String(input.route);
      const { handle, skill } = input.text;
      const resolve = () => {
        owner.signal.throwIfAborted();
        if (directory.route(route) !== r || !store.savedPaths().includes(r.path)) throw Error();
        rejectArchivedRoute(store.projectThreads(r.path), r.id);
        if (handle.length === 48) return host.resolveMobileBrowse?.(r.path, handle);
        const entry = historyLinks.get(handle);
        if (entry?.route === route && entry.expires > Date.now()) return entry.input;
      };
      const selected = resolve();
      if (!selected) throw Error();
      const result = await browseResource(selected, r.path, binary, owner.signal, skill);
      const current = resolve();
      if (!current || !sameComposerResource(selected, current)) throw Error();
      return result;
    }
    if (input.action === "filePreview") {
      const href = input.text;
      const route = String(input.route);
      if (typeof href !== "string" || href.length > 2048) throw new Error("rejected");
      if (attachmentPreviews.authorized(route, href, input.op)) {
        const cached = attachmentPreviews.read(input.op);
        const preview =
          cached ??
          (await recoverAttachment(
            route,
            r,
            href,
            cat.threads.map((t) => t.id),
          ));
        assertRoute(route, r);
        if ("documentPath" in preview) {
          const text = await readStagedDocument(
            host.attachmentDirectory,
            r.path,
            r.id,
            preview.documentPath,
            preview.relativePath,
          );
          assertRoute(route, r);
          return { relativePath: preview.relativePath, text, document: true };
        }
        return preview;
      }
      const image = input.op === receipts.identity("linked-image", route, href);
      if (!image && input.op !== receipts.identity("linked-file", route, href))
        throw new Error("rejected");
      const { path, line, endLine } = projectMarkdownTarget(href, r.path);
      if (!path || (image && !projectImageExtension.test(path))) throw Error("rejected");
      const preview = await readProjectFilePreview(r.path, path);
      assertRoute(route, r);
      if (image && !("imageUrl" in preview)) throw Error("rejected");
      if ("documentText" in preview)
        return { relativePath: preview.relativePath, text: preview.documentText, document: true };
      return { ...preview, line, endLine };
    }
    if (input.action === "resources") {
      const kind = input.text;
      if (!host.listMobileResources || (kind !== "apps" && kind !== "plugins" && kind !== "skills"))
        throw Error();
      const catalog = await host.listMobileResources({ workspacePath: r.path, kind }, r.id);
      assertRoute(route, r);
      return mobileCatalog(catalog);
    }
    if (input.action === "history" || input.action === "timeline") {
      if (readers.has(r)) throw Error();
      readers.add(r);
      try {
        let model: ThreadTimeline["model"];
        const permission =
          input.action === "timeline" && !input.text
            ? host.readThreadPermission?.(r.path, r.id).catch(() => undefined)
            : undefined;
        const route = String(input.route);
        const cursor = typeof input.text === "string" ? timelineCursors.get(input.text) : undefined;
        if (input.text !== undefined && (!cursor || cursor.route !== route))
          throw Error("历史已变化，请刷新。");
        const rows = await read(
          r.path,
          binary,
          AbortSignal.any([owner.signal, AbortSignal.timeout(12_000)]),
          r.id,
          cat.threads.some((t) => t.id === r.id),
          cat.threads.map((t) => t.id),
          undefined,
          (value) => {
            model = value ?? undefined;
          },
          undefined,
          { before: cursor?.before, limit: 4, fresh: !cursor },
        );
        const permissionMode = effectivePermission(await permission);
        owner.signal.throwIfAborted();
        if (directory.route(input.route as string) !== r || !store.savedPaths().includes(r.path))
          throw Error();
        rejectArchivedRoute(store.projectThreads(r.path), r.id);
        const own = rows.filter((t) => t.threadId === r.id);
        if (input.action === "history")
          return {
            lines: recentText(own).map((row) => withFileLinks(String(input.route), r.path, row)),
          };
        const last = cursor?.last ?? own.at(-1)?.turnId;
        if (cursor && !cursor.before && own.at(-1)?.turnId !== last)
          throw Error("历史已变化，请刷新。");
        const page = timelinePage(
          own,
          (turn) => {
            const key = editKey(route, turn, last!);
            if (key && cursor?.before) {
              editPages.set(key, cursor.before);
              if (editPages.size > 1024) editPages.delete(editPages.keys().next().value!);
            }
            return key;
          },
          cursor?.offset,
          (turn, offset) =>
            receipts.identity(
              "history-page",
              String(input.route),
              last!,
              turn.turnId,
              String(offset),
            ),
          (resource) => historyLink(String(input.route), resource),
          (name, content) => {
            const attachment = attachmentPreviews.attachment(route, name, content);
            if (attachment.preview) {
              const key = JSON.stringify([route, attachment.preview.href]);
              attachmentPages.delete(key);
              attachmentPages.set(key, cursor?.before);
              if (attachmentPages.size > 1024)
                attachmentPages.delete(attachmentPages.keys().next().value!);
            }
            return attachment;
          },
          host.readLoadedExecution && loadedTimelineDuration(r.path, host.readLoadedExecution),
        );
        const before = page.before ? cursor?.before : own[0]?.historyBefore;
        let receipt: string | undefined;
        if (last && (before || page.before)) {
          receipt =
            "0.0." +
            receipts.identity("timeline-window", route, last, before ?? "", page.before ?? "");
          timelineCursors.delete(receipt);
          timelineCursors.set(receipt, { route, last, before, offset: page.before });
          if (timelineCursors.size > 1024)
            timelineCursors.delete(timelineCursors.keys().next().value!);
        }
        return {
          ...(receipt ? { before: receipt } : {}),
          lines: page.lines.map((row) => withFileLinks(String(input.route), r.path, row)),
          ...(model && { model }),
          ...(isPermissionMode(permissionMode) && { permissionMode }),
        };
      } finally {
        readers.delete(r);
      }
    }
    if (!isOp(input.op)) throw Error();
    if (input.options !== undefined && !isChatOptions(input.options)) throw Error();
    const options: ChatOptions = input.options ?? {};
    const signature = JSON.stringify([
      options.permissionMode ?? "read-only",
      options.model ?? null,
      options.effort ?? null,
      options.resourceHandles ?? [],
      ...(options.computerUse ? [{ computerUse: true }] : []),
      ...(options.resourceOffsets ? [options.resourceOffsets] : []),
      ...(options.editKey ? [options.editKey] : []),
      ...(options.followSessionPermission ? [true] : []),
      ...(options.attachments
        ? [
            options.attachments.map(({ name, mimeType, base64 }) =>
              fingerprint([name, mimeType, base64]),
            ),
          ]
        : []),
    ]);
    const op = input.op;
    const requestSignature = fingerprint([input.text, signature]);
    const prev = lookup(op);
    if (prev) {
      if (
        prev.route !== input.route ||
        (input.action === "send" && prev.signature !== requestSignature)
      )
        throw Error();
      if (input.action === "send") onReplay?.();
      if (input.action === "progress" && prev.recoverTurn) {
        const value = await recoverProgress(op, prev.route, r, prev.recoverTurn);
        assertRoute(prev.route, r);
        return value;
      }
      return outgoingProgress(prev.value, prev.route, r.path);
    }
    if (input.action === "progress") {
      // The client can save an operation before its POST reaches this host.
      if (receipts.get(op)) throw Error("rejected");
      return { status: "unknown", reply: "" } satisfies Progress;
    }
    if (input.action !== "send" || !isChatSubmission(input.text, options)) throw Error();
    // Keep overflow out of the receipt table after ruling out an existing operation.
    if (operations.size >= 256)
      return { status: "failed", reply: "", submissionRejected: true } satisfies Progress;
    const entry: Operation = {
      mode: options.permissionMode ?? "read-only",
      signature: requestSignature,
      route: input.route as string,
      path: r.path,
      thread: r.id,
      value: { status: "pending", reply: "" } as Progress,
    };
    receipts.reserve(op, entry.route, requestSignature);
    operations.set(op, entry);
    let editFrom: SubmitMessage["editFrom"];
    const inputAttachments = options.attachments ?? [];
    const imageFiles = inputAttachments.filter((item) => isMobileChatImageMimeType(item.mimeType));
    let images: string[];
    let files: NonNullable<SubmitMessage["attachments"]>;
    try {
      images = validateImageInputs(
        imageFiles.map(({ mimeType, base64 }) => `data:${mimeType};base64,${base64}`),
      );
      files = validateFileAttachments(
        inputAttachments.filter((item) => !isMobileChatImageMimeType(item.mimeType)),
      );
      const match = models.find((model) => model.id === options.model);
      if (options.model && (!match || (options.effort && !match.efforts.includes(options.effort))))
        throw Error();
      if (options.editKey) {
        const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(12_000)]);
        const before = editPages.get(options.editKey);
        const load = async (cursor?: string) =>
          (
            await read(
              r.path,
              binary,
              signal,
              r.id,
              cat.threads.some((t) => t.id === r.id),
              cat.threads.map((t) => t.id),
              undefined,
              undefined,
              undefined,
              { limit: 4, before: cursor, fresh: true },
            )
          ).filter((t) => t.threadId === r.id);
        const tail = await load();
        const last = tail.at(-1)?.turnId;
        const history = before ? await load(before) : tail;
        const original =
          last && history.find((t) => editKey(entry.route, t, last) === options.editKey);
        if (!original || !last) throw Error();
        assertRoute(entry.route, r);
        editFrom = {
          turnId: original.turnId,
          expectedLastTurnId: last,
          originalText: original.prompt,
        };
      }
      if (options.followSessionPermission) {
        const current = effectivePermission(
          await host.readThreadPermission?.(r.path, r.id).catch(() => undefined),
        );
        if (current !== options.permissionMode) {
          entry.value.failureReason = "permission-changed";
          throw Error();
        }
        assertRoute(entry.route, r);
      }
      if (options.permissionMode === "full-access" && !fullAccessAvailable()) {
        entry.value.failureReason = "permission-changed";
        throw Error();
      }
      const commitSend =
        commitRoute &&
        (async () => {
          try {
            await commitRoute();
          } catch {
            entry.value.status = "failed";
            if (!entry.turn) {
              entry.value.submissionRejected = true;
              entry.value.failureReason = "permission-changed";
            }
            retainTerminal(op, entry);
            streams.notify(op);
            receipts.update(op, "failed", entry.value.failureReason ?? null);
            throw new Error("移动设备授权已变化，消息未发送。");
          }
        });
      const submission: SubmitMessage = {
        workspacePath: r.path,
        expectedThreadId: r.id,
        ...(editFrom && { editFrom }),
        requestId: op,
        text: input.text,
        ...(options.computerUse && { computerUse: true as const }),
        ...(images.length && { images }),
        ...(files.length && { attachments: files }),
        permissionMode: options.permissionMode ?? "read-only",
        ...(options.resourceHandles?.length ? { resourceHandles: options.resourceHandles } : {}),
        ...(options.resourceOffsets && { resourceOffsets: options.resourceOffsets }),
        ...(options.model
          ? {
              options: {
                model: options.model,
                ...(options.effort ? { effort: options.effort } : {}),
              },
            }
          : {}),
      };
      if (diagnostics) {
        try {
          registerMobileExecutionTrace(submission, (traceKey) => {
            entry.executionTrace = { traceKey, observe: diagnostics.observe };
            diagnostics.onTrace(traceKey);
          });
        } catch {
          // A missing diagnostic link must never reject the send.
        }
      }
      host.submitMessage(submission, "mobile", ...(commitSend ? ([commitSend] as const) : []));
    } catch {
      owner.signal.throwIfAborted();
      entry.value.status = "failed";
      if (!entry.turn) entry.value.submissionRejected = true;
      retainTerminal(op, entry);
      receipts.update(
        op,
        "failed",
        entry.value.failureReason ?? (entry.turn ? null : "submission-rejected"),
      );
      streams.notify(op);
      return entry.value;
    }
    announce({
      workspacePath: r.path,
      requestId: op,
      event: {
        type: "mobileInput",
        threadId: r.id,
        text: input.text,
        ...(images.length && {
          imageAttachments: images.map((url, index) => ({
            name: imageFiles[index].name,
            index,
            url,
          })),
        }),
        ...(files.length && {
          fileAttachments: files.map(({ name }, index) => ({ name, index })),
        }),
        ...(editFrom && { editFrom }),
      },
    });
    return outgoingProgress(entry.value, entry.route, r.path);
  }
  function observe(message: DesktopConversationEvent) {
    if (owner.signal.aborted) return;
    if (message.sideChat) {
      if ("threadId" in message.event && typeof message.event.threadId === "string")
        approvals.markSideThread(message.workspacePath, message.event.threadId);
      approvals.observe(message);
      return;
    }
    const questionCount = questions.observe(message);
    activities = updateActivity(activities, message, Date.now());
    responses.observe(message, desktopFocused());
    approvals.observe(message);
    const { requestId, workspacePath, event: e } = message;
    const item = operations.get(requestId);
    if (!item || item.value.status !== "pending") return;
    if (item.path !== workspacePath || ("threadId" in e && e.threadId !== item.thread)) return;
    if (e.type === "turn") {
      const turn = item.turn ?? e.turnId;
      if (!item.turn) {
        item.turn = turn;
        item.value.turnAccepted = true;
        try {
          receipts.observeTurn(requestId, turn);
        } catch {
          console.warn("Could not persist the observed mobile turn ID.");
        }
      }
      item.transcript ??= new MobileTranscript(item.thread, turn, (name, content) =>
        attachmentPreviews.attachment(item.route, name, content),
      );
      if (host.interruptTurn && host.steerTurn) item.value.controlMode = item.mode;
      streams.notify(requestId);
      return;
    }
    if ("turnId" in e && e.turnId !== item.turn) return;
    if (questionCount !== undefined) item.value.pendingQuestions = questionCount;

    if (e.type === "interrupted" || e.type === "completed") item.value.status = e.type;
    else if (e.type === "error") {
      if (terminalConflict in e) item.conflict = true;
      if (e.submissionRejected && !item.turn) {
        item.value.status = "failed";
        item.value.submissionRejected = true;
      } else item.value.status = turnErrorStatus(e);
    } else if (e.type === "mobileSteer" || !("turnId" in e) || !item.transcript?.observe(e)) {
      if (questionCount !== undefined) streams.notify(requestId);
      return;
    }
    if (item.transcript) {
      const lines = item.transcript.lines(
        "stream",
        item.value.status === "pending",
        e.type === "completed" ? e.durationMs : undefined,
        item.value.status === "interrupted",
      );
      if (lines.length) item.value.timeline = lines;
      else delete item.value.timeline;
      item.value.reply = lines
        .filter((l) => l.role === "assistant" && l.text)
        .map((l) => l.text)
        .join("\n")
        .slice(0, 8000);
      const commands = lines.flatMap((l) => (l.role === "command" ? [l] : [])).slice(-6);
      if (commands.length) item.value.commands = commands;
      else delete item.value.commands;
    }
    if (item.value.status !== "pending") {
      retainTerminal(requestId, item);
      try {
        receipts.update(
          requestId,
          item.value.status,
          item.conflict
            ? "terminal-conflict"
            : item.value.submissionRejected
              ? "submission-rejected"
              : null,
        );
      } catch {
        // The pre-submit receipt still prevents replay after a restart.
        console.warn("Could not persist final mobile operation status.");
      }
    }
    streams.notify(requestId);
  }
  return {
    dispatch,
    delegated(path: string, thread: string, status: "completed" | "failed" | "question" | "auth") {
      if (owner.signal.aborted) return;
      responses.delegated(path, thread, status, desktopFocused());
    },
    observe,
    stream,
    approvals,
    close() {
      owner.abort();
      const closeFileIndex = fileIndex?.close();
      questions.clear();
      timelineCursors.clear();
      editPages.clear();
      attachmentPages.clear();
      attachmentPreviews.clear();
      historyLinks.clear();
      streams.close();
      operations.clear();
      terminal.clear();
      creations.clear();
      receipts.close();
      return closeFileIndex;
    },
  };
}

export type MobileChatBridge = ReturnType<typeof chatBridge>;
