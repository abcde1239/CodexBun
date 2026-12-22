import type { WorkspaceRuntime } from "../lanes/runtime.ts";
import { computerInstruction } from "../../tools/computer/windowRequest.ts";
import { LostTurnReceipt, recoveryNotice } from "../../codex/turns/turnReconciliation.ts";
import type { RecoveryStatus, SubmitMessage } from "@shared/conversation/conversation.ts";
import {
  ComputerSelectionUnavailable,
  ConfirmedTurnFailure,
  ConversationProviderMismatch,
} from "../../codex/turns/turnFailure.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { invalidComposerResources } from "../../codex/resources/composerResources.ts";
import {
  alreadyContinued,
  observeRecoverySource,
  readRecoveryTail,
  unsafeContinuation,
} from "../../codex/turns/continuationRecovery.ts";
import type { TurnOptions } from "@shared/composer/composerModel.ts";
import { runningReview } from "../reviews/detachedReviews.ts";
import {
  readProjectTurnOutcome,
  verifySpawnedProjectThread,
} from "../../codex/threads/projectThreads.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import type { ComposerFileAttachment } from "@shared/composer/attachmentInput.ts";
import { submissionAttachmentDisplay } from "./mainChatSubmission.ts";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import { validQueueId } from "./messageQueue.ts";
import { CONTINUE_PROMPT } from "@shared/conversation/conversation.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import { assertFullAccessAvailable, type SendPolicy } from "../../codex/turns/permissionAdapter.ts";
import { mainChatEngineKey } from "../../codex/runtime/engineOverrides.ts";
import { projectHasOperation } from "../projects/projectTools.ts";
import { rejectArchivedRoute } from "../threads/threadCatalog.ts";
import { UnconfirmedEditRevert } from "../../codex/turns/editResend.ts";
import type { Conversation, Submission } from "./mainChatSubmission.ts";
import {
  emitExecutionObservation,
  observeExecutionQueue,
} from "../../orchestration/execution/observation.ts";
import {
  hasExecutionTerminalConflict,
  observeExecutionTerminal,
  readDesktopQueueOrigin,
} from "../../orchestration/execution/executionRecord.ts";
import { terminalConflict } from "../../orchestration/execution/mobileReplay.ts";
import type { TurnTerminalEvidence } from "../../codex/client/conversation.ts";
import { editingProjects, liveWorkspaceScopes } from "../lanes/workspaceScopes.ts";
type SubmittedScope = Pick<SubmitMessage, "expectedThreadId" | "permissionMode">;

type TurnInput = Pick<
  Submission,
  | "requestId"
  | "origin"
  | "commit"
  | "continueFromTurnId"
  | "agentsConcurrencyLimit"
  | "resourceHandles"
  | "resourceOffsets"
  | "editFrom"
> & {
  text: string;
  images?: string[];
  attachments?: ComposerFileAttachment[];
  options?: TurnOptions;
  mode?: SendPolicy;
  submittedScope?: SubmittedScope;
  recoveredQueueId?: string;
  selectedComputerInstruction?: string;
  onExecutionTrace?: (traceKey: number) => void;
  beforeDispatch?: () => void;
};

export function createMainChatExecution({
  state,
  requireLiveScratch,
  store,
  ownedThreadId,
  readOwnedRoute,
  queue,
  recoveryProject,
  computerWindowAvailable,
  previews,
  ownsSubmission,
  publish,
  options,
  threadCatalog,
  historyOwner,
  executionHistory,
  engineCwd,
  retired,
  conversationRoutes,
  retireScratchConnection,
  newLocalChatRequired,
  composerHandles,
  connect,
  liveWorkspaceScope,
  publishTurnEvent,
  deliverTurnEvent,
  assertReviewEnabled,
}: WorkspaceRuntime) {
  const continuationClaims = new WeakMap<Workspace, Map<string, Set<string>>>();
  // Discovery may be reused by its exact live writer, never by a replacement connection.
  const verifiedOrdinaryRoutes = new WeakMap<
    Conversation,
    { workspace: Workspace; owner: AbortController }
  >();

  // Validate and reserve synchronously, including while opening the engine for the first turn.
  function start({
    text,
    requestId,
    images: inputImages,
    attachments = [],
    options: turnOptions,
    mode = "read-only",
    submittedScope,
    continueFromTurnId,
    recoveredQueueId,
    agentsConcurrencyLimit,
    resourceHandles,
    editFrom,
    origin,
    commit,
    resourceOffsets,
    selectedComputerInstruction,
    onExecutionTrace,
    beforeDispatch,
  }: TurnInput) {
    if (state.windowClosed || state.closing || state.changing || state.loading)
      throw new Error("Workspace is busy or closing");
    if (!state.current) throw new Error("Select a workspace first");
    requireLiveScratch(state.current);
    const images = validateImageInputs(inputImages);
    if (typeof text !== "string" || (!text.trim() && !images.length && !attachments.length))
      throw new Error("A message must contain text or images, or include a file attachment");
    if (state.active) throw new Error("A Codex turn is already in progress");
    if (store && !state.hydrated) throw new Error("Restore the workspace history before sending");
    if (continueFromTurnId !== undefined) {
      if (!requestId || requestId !== requestId.trim())
        throw new Error("继续请求需要新的请求标识。");
      if (text !== CONTINUE_PROMPT || images.length || attachments.length)
        throw new Error("继续请求只能发送固定提示，不能附带附件。");
      if (mode !== "read-only") throw new Error("继续请求只能使用只读模式。未发送消息。");
      if (
        !state.latestTurn?.interrupted ||
        state.latestTurn.turnId !== continueFromTurnId ||
        state.latestTurn.workspace !== state.current ||
        state.latestTurn.threadId !== (state.session?.threadId ?? state.viewedThread?.id) ||
        state.latestTurn.threadId !== ownedThreadId(state.current)
      )
        throw new Error("只能继续当前会话最近一次中断的回合。");
      if (
        continuationClaims
          .get(state.current)
          ?.get(state.latestTurn.threadId)
          ?.has(continueFromTurnId)
      )
        throw new Error(alreadyContinued);
    }
    const workspace = state.current;
    if (runningReview(workspace.path, ownedThreadId(workspace)))
      throw new Error("独立审查正在运行。");
    if (projectHasOperation(workspace.path))
      throw new Error("项目工具操作正在运行，请结束后再发送。");
    const targetThread = state.viewedThread?.id ?? state.session?.threadId;
    if (
      targetThread &&
      [...liveWorkspaceScopes].some((read) => {
        const scope = read();
        return workspace.kind === "projectless"
          ? scope.activeLocalThread === targetThread
          : scope.activePath === workspace.path && scope.threadId === targetThread;
      })
    )
      throw new Error("此会话已有运行中的回合。");
    if (editingProjects.has(workspace.path)) throw new Error("另一窗口正在编辑此项目的会话。");
    if (editFrom) {
      const threadId = ownedThreadId(workspace);
      if (
        !threadId ||
        !requestId ||
        requestId !== requestId.trim() ||
        queue.peek() ||
        queue.listRecovered(workspace, threadId).length ||
        [...liveWorkspaceScopes].some((read) => read().activePath === workspace.path)
      )
        throw new Error("会话存在进行中的操作、排队消息或重复请求，无法编辑重发。");
    }
    const viewed = state.viewedThread?.workspace === workspace ? state.viewedThread.id : undefined;
    const submission: Submission = {
      origin,
      commit,
      ...(origin === "mobile" &&
        viewed &&
        requestId && {
          ...(state.session && state.dirty && { refreshMobileHistory: true as const }),
          mobileEvents: [
            {
              workspacePath: workspace.path,
              requestId,
              mobileSequence: 0,
              event: {
                type: "mobileInput",
                ...(selectedComputerInstruction && { computerUse: true as const }),
                threadId: viewed,
                text,
                ...submissionAttachmentDisplay(images, attachments),
                ...(editFrom && { editFrom }),
              },
            },
          ],
        }),
      workspace,
      requestId,
      ...(selectedComputerInstruction && {
        observeOnly: Boolean(turnOptions?.review || turnOptions?.collaborationMode === "plan"),
        computerInstruction: selectedComputerInstruction,
      }),
      ...(viewed ? { resume: { id: viewed } } : {}),
      continueFromTurnId,
      agentsConcurrencyLimit,
      resourceHandles,
      resourceOffsets,
      editFrom,
    };
    if (recoveredQueueId !== undefined) {
      const threadId = ownedThreadId(workspace);
      if (
        !validQueueId(recoveredQueueId) ||
        !threadId ||
        (state.session?.threadId ?? viewed) !== threadId
      )
        throw new Error("暂停消息已失效，请重新加载当前会话。");
      if (workspace.kind !== "projectless" && store) recoveryProject(workspace.path, threadId);
      const row = queue.reserveRecovered(
        workspace,
        threadId,
        recoveredQueueId,
        text,
        images,
        turnOptions,
        attachments,
      );
      submission.dispatch = { row };
      submission.links = { queueId: row.id };
    }
    beforeDispatch?.();
    if (editFrom) editingProjects.add(workspace.path);
    state.active = submission;
    emitExecutionObservation(
      options.readExecutionObserver,
      submission,
      "submitted",
      undefined,
      undefined,
      onExecutionTrace,
    );
    const row = submission.dispatch?.row;
    return row
      ? run(submission, row.text, row.images, row.options, mode, row.attachments)
      : run(submission, text, images, turnOptions, mode, attachments, submittedScope);
  }

  function recordOwnedTerminal(submission: Submission, evidence: TurnTerminalEvidence) {
    if (
      !ownsSubmission(submission) ||
      submission.conversation !== state.session ||
      evidence.threadId !== submission.conversation?.threadId ||
      evidence.turnId !== submission.turnId
    )
      return;
    observeExecutionTerminal(submission, evidence);
  }

  function revokeContinuation(source: NonNullable<typeof state.latestTurn>) {
    source.interrupted = false;
    source.terminalConflict = true;
    delete source.recovery;
  }

  function revokeConflictingTerminal(submission: Submission) {
    submission.terminal = "conflict";
    submission.durationMs = undefined;
    // The raw recovery observer stops with the first receipt and can miss a conflict.
    delete submission.recovery;
    const latest = state.latestTurn;
    if (
      latest?.workspace === submission.workspace &&
      latest.threadId === submission.conversation?.threadId &&
      latest.turnId === submission.turnId
    )
      revokeContinuation(latest);
  }

  function sealTerminal(submission: Submission, deliver = true) {
    const pending = submission.pendingTerminal;
    if (!pending) return;
    delete submission.pendingTerminal;
    const evidence = pending.take();
    if (!ownsSubmission(submission) || submission.conversation !== state.session) return;
    if (evidence) recordOwnedTerminal(submission, evidence);
    if (submission.terminal === "conflict") {
      revokeConflictingTerminal(submission);
      if (deliver) throw new Error(recoveryNotice.unknown);
      return;
    }
    // A failed send may still have terminal evidence. Keep it for reconciliation,
    // but do not publish it as a confirmed turn or grant Continue.
    if (!deliver) return;
    const latest = state.latestTurn;
    const { event } = pending;
    if (
      latest?.workspace === submission.workspace &&
      latest.threadId === event.threadId &&
      latest.turnId === event.turnId
    )
      latest.interrupted = submission.terminal === "interrupted";
    if (submission.terminal === event.type) deliverTurnEvent(submission, event);
  }

  function finishSubmission(submission: Submission, succeeded: boolean) {
    submission.computerTurn?.close();
    submission.pendingTerminal?.take();
    delete submission.pendingTerminal;
    if (state.active !== submission) return;
    if (ownsSubmission(submission)) {
      executionHistory.remember(submission);
      if (submission.terminal !== undefined)
        emitExecutionObservation(
          options.readExecutionObserver,
          submission,
          "terminal",
          submission.durationMs,
          submission.terminal,
        );
    }
    // Cancelling a preview never delays the FIFO reservation transfer.
    previews.cancel();
    const entry = queue.peek();
    const { workspace, conversation, requestId, turnId } = submission;
    if (
      entry &&
      succeeded &&
      submission.terminal === "completed" &&
      requestId &&
      turnId &&
      conversation &&
      conversation === state.session &&
      ownsSubmission(submission) &&
      !state.controller?.signal.aborted &&
      entry.origin.workspacePath === workspace.path &&
      entry.origin.threadId === conversation.threadId
    ) {
      let selected = false;
      try {
        selected = ownedThreadId(workspace) === conversation.threadId;
      } catch {
        // A changed project root or unreadable route must not receive queued input.
      }
      if (selected) {
        queue.shift();
        const after = {
          workspacePath: workspace.path,
          requestId,
          threadId: conversation.threadId,
          turnId,
        };
        const next: Submission = {
          origin: submission.origin,
          executionOrigin: readDesktopQueueOrigin(submission),
          workspace,
          requestId: entry.id,
          dispatch: { row: entry, after },
          links: { queueId: entry.id },
          ...queue.resourcesFor(entry),
          ...(queue.computerFor(entry) && {
            computerInstruction: computerInstruction(entry.text),
          }),
        };
        // Transfer the reservation without a gap for navigation or a competing send.
        state.active = next;
        emitExecutionObservation(options.readExecutionObserver, next, "submitted");
        void run(
          next,
          entry.text,
          entry.images,
          entry.options,
          queue.permissionFor(entry),
          entry.attachments,
        );
        return;
      }
    }
    state.active = undefined;
    const abandoned = queue.abandon();
    try {
      for (const row of abandoned) publishPaused(row);
    } finally {
      state.onSubmissionIdle?.();
    }
  }

  function publishPaused(row: DurableQueueRow, persistenceUnconfirmed = false) {
    publish?.({
      workspacePath: row.origin.workspacePath,
      requestId: row.id,
      event: {
        type: "queuedMessageAbandoned",
        origin: row.origin,
        ...(persistenceUnconfirmed && { persistenceUnconfirmed: true as const }),
      },
    });
  }

  async function run(
    submission: Submission,
    text: string,
    images: string[],
    turnOptions?: TurnOptions,
    mode: SendPolicy = "read-only",
    attachments: ComposerFileAttachment[] = [],
    submittedScope?: SubmittedScope,
  ) {
    submission.firstTextStart = performance.now();
    const { workspace, dispatch, continueFromTurnId, editFrom } = submission;
    let succeeded = false;
    let startAttempted = false;
    let editReverted = false;
    const queuedDispatch = dispatch && queue.prepareDispatch(workspace, dispatch.row);
    const computerSelected = Boolean(submission.computerInstruction);
    const verifyComputerSelection = () => {
      if (computerSelected && !computerWindowAvailable(submission.origin))
        throw new ComputerSelectionUnavailable();
    };
    try {
      assertFullAccessAvailable(mode, options.fullAccessAvailable);
      verifyComputerSelection();
      const existing = state.session;
      const existingOwner = state.controller;
      const existingRoute = existing && conversationRoutes.get(existing);
      let childScope = existingRoute?.childScope;
      const initialRoute = readOwnedRoute(workspace);
      const id = initialRoute.threadId;
      const assertSelectedThread = (selected: string | null) => {
        if (
          selected !== (existing?.threadId ?? submission.resume?.id ?? null) ||
          (submission.resume && submission.resume.id !== selected)
        ) {
          state.hydrated = false;
          throw new Error("A saved thread is available; reload workspace history before sending");
        }
      };
      assertSelectedThread(id);
      if (
        !ownsSubmission(submission) ||
        state.session !== existing ||
        state.controller !== existingOwner
      )
        throw new Error("Workspace conversation is no longer active");
      const providerChanged = existing?.providerSelectionChanged?.() === true;
      // Recipient grants never cross a physical connection. Preserve a chat's
      // verified connection for ordinary and selected turns with the same policy.
      const settingsChanged =
        existingRoute &&
        existingRoute.engineOverridesKey !== mainChatEngineKey(options.readEngineOverrides?.());
      const reuseComputerConnection =
        existingRoute &&
        (computerSelected || existingRoute.computerUsed) &&
        mode === existingRoute.mode &&
        submission.agentsConcurrencyLimit === existingRoute.agentsConcurrencyLimit &&
        !settingsChanged;
      const renew =
        existing &&
        (editFrom ||
          settingsChanged ||
          (!reuseComputerConnection &&
            (computerSelected || existingRoute?.computerUsed || mode !== "read-only")) ||
          retired.has(existing) ||
          existing.isDisconnected?.() ||
          providerChanged);
      const verifiedRoute = existing && verifiedOrdinaryRoutes.get(existing);
      const reuseVerifiedOrdinary =
        !renew &&
        state.opening &&
        existingOwner &&
        !existingOwner.signal.aborted &&
        verifiedRoute?.owner === existingOwner &&
        verifiedRoute.workspace === workspace;
      // An existing session can call out above; never reuse its pre-callback snapshot.
      const routeForArchive = existing ? readOwnedRoute(workspace) : initialRoute;
      if (existing) {
        if (
          !ownsSubmission(submission) ||
          state.session !== existing ||
          state.controller !== existingOwner
        )
          throw new Error("Workspace conversation is no longer active");
        assertSelectedThread(routeForArchive.threadId);
      }
      const { catalog } = routeForArchive;
      let verifiedOrdinary = false;
      if (catalog) {
        rejectArchivedRoute(catalog, id);
        if (
          !childScope &&
          !reuseVerifiedOrdinary &&
          id &&
          (!existing || editFrom || isCodexThreadId(id)) &&
          !catalog.threads.some((row) => row.id === id)
        ) {
          try {
            await threadCatalog.verifyDiscoveredThread(workspace.path, id, historyOwner.signal);
            verifiedOrdinary = true;
          } catch (cause) {
            if (editFrom || !isCodexThreadId(id)) throw cause;
            if (!ownsSubmission(submission))
              throw new Error("Workspace conversation is no longer active");
            const fresh = readOwnedRoute(workspace);
            if (fresh.threadId !== id || !fresh.catalog)
              throw new Error("Workspace conversation is no longer active");
            rejectArchivedRoute(fresh.catalog, id);
            childScope = await verifySpawnedProjectThread(
              workspace.path,
              options.binary,
              historyOwner.signal,
              id,
              fresh.catalog.threads.map((row) => row.id),
            );
          }
          if (
            !ownsSubmission(submission) ||
            ownedThreadId(workspace) !== id ||
            state.session !== existing ||
            state.controller !== existingOwner
          )
            throw new Error("Workspace conversation is no longer active");
        }
      }
      // Resolved policy preserves legacy main-chat defaults; it is not explicit child consent.
      if (
        childScope &&
        (submittedScope?.expectedThreadId !== childScope.threadId ||
          submittedScope.permissionMode !== "read-only" ||
          mode !== "read-only" ||
          editFrom)
      )
        throw new Error("已核验的子代理会话仅允许明确选择后的只读续聊。");
      if (continueFromTurnId !== undefined) {
        const source = state.latestTurn;
        const sendingOwner = state.controller;
        if (
          !id ||
          !source?.interrupted ||
          source.workspace !== workspace ||
          source.threadId !== id ||
          source.turnId !== continueFromTurnId
        )
          throw new Error(unsafeContinuation);
        // Persisted history can omit transient tool starts. A clean snapshot can
        // corroborate, but cannot replace, an observation of the original live turn.
        const history =
          workspace.kind === "projectless"
            ? "inert"
            : await readRecoveryTail(
                engineCwd(workspace),
                options.binary,
                historyOwner.signal,
                id,
                continueFromTurnId,
              );
        if (
          !source.recovery?.isInertInterrupted(continueFromTurnId) ||
          !ownsSubmission(submission) ||
          state.session !== existing ||
          state.controller !== sendingOwner ||
          sendingOwner?.signal.aborted ||
          state.latestTurn !== source ||
          ownedThreadId(workspace) !== id
        )
          throw new Error(unsafeContinuation);
        if (history === "conflict") revokeContinuation(source);
        if (history !== "inert") throw new Error(unsafeContinuation);
      }
      if (renew) {
        if (
          workspace.kind === "projectless" &&
          (state.scratch?.threadId !== existing.threadId ||
            (existing.isDisconnected?.() && !retired.has(existing)))
        ) {
          await retireScratchConnection(workspace, existing);
          throw new Error(newLocalChatRequired);
        }
        retired.add(existing);
        await existing.close();
        if (!ownsSubmission(submission) || ownedThreadId(workspace) !== existing.threadId)
          throw new Error("Workspace conversation is no longer active");
        state.opening = undefined;
      }
      const { resourceHandles } = submission;
      const verifyResources = async (conversation: Conversation) => {
        if (!resourceHandles?.length) return;
        const assertScope = () => {
          if (!ownsSubmission(submission) || ownedThreadId(workspace) !== id)
            throw invalidComposerResources();
          return composerHandles.resolve(workspace.path, resourceHandles);
        };
        const inputs = assertScope();
        let eligible: boolean;
        try {
          eligible = await conversation.verifyComposerResources(inputs);
        } catch {
          // Do not reuse a connection with an unconfirmed discovery RPC in flight.
          retired.add(conversation);
          void conversation.close();
          throw invalidComposerResources();
        }
        assertScope();
        if (!eligible) throw invalidComposerResources();
        return inputs.map((input, i) => ({
          ...input,
          draftOffset: submission.resourceOffsets?.[i],
        }));
      };
      let resourceInputs: Awaited<ReturnType<typeof verifyResources>>;
      const openingConnection = renew || !existing || !state.opening;
      const verifyProviderSelection = (candidate: Conversation) => {
        if (candidate.providerSelectionChanged?.())
          throw new ConversationProviderMismatch("供应商设置刚刚更新，请重新发送。");
        candidate.assertProviderModel?.(turnOptions?.model);
      };
      const conversation = await connect(
        workspace,
        openingConnection || childScope ? (id ?? undefined) : undefined,
        mode,
        submission.agentsConcurrencyLimit,
        {
          title:
            !text.trim() && attachments.length
              ? "附件会话"
              : workspace.kind === "projectless"
                ? text
                : text.trim() || "图片会话",
          useProviderDefault: providerChanged,
          childScope,
          beforeBind: openingConnection
            ? async (candidate) => {
                resourceInputs = await verifyResources(candidate);
                verifyProviderSelection(candidate);
              }
            : undefined,
        },
      );
      if (resourceHandles?.length && !openingConnection)
        resourceInputs = await verifyResources(conversation);
      const verifyOwnedRoute = (checkArchive = true) => {
        if (
          !ownsSubmission(submission) ||
          state.session !== conversation ||
          state.controller?.signal.aborted
        )
          throw new Error("Workspace conversation is no longer active");
        const { threadId, catalog } = readOwnedRoute(workspace);
        if (threadId !== conversation.threadId)
          throw new Error("Workspace conversation is no longer active");
        if (checkArchive && catalog) rejectArchivedRoute(catalog, threadId);
      };
      const verifyOwner = (checkArchive = true) => {
        assertFullAccessAvailable(mode, options.fullAccessAvailable);
        verifyComputerSelection();
        verifyOwnedRoute(checkArchive);
      };
      submission.conversation = conversation;
      const checksProvider =
        !openingConnection &&
        Boolean(conversation.providerSelectionChanged || conversation.assertProviderModel);
      verifyOwner(!checksProvider);
      const route = conversationRoutes.get(conversation);
      if (route && computerSelected) route.computerUsed = true;
      if (checksProvider) {
        verifyProviderSelection(conversation);
        verifyOwner();
      }
      if (verifiedOrdinary && state.controller)
        verifiedOrdinaryRoutes.set(conversation, { workspace, owner: state.controller });
      const commit =
        submission.commit &&
        (async () => {
          await submission.commit!();
          verifyOwner();
        });
      if (editFrom) {
        await conversation.revertForEdit(
          editFrom,
          () => {
            verifyOwner();
            if (
              !store ||
              queue.peek() ||
              queue.listRecovered(workspace, conversation.threadId).length
            )
              throw new Error("会话存在排队消息，无法编辑重发。");
          },
          () => {
            editReverted = true;
            submission.links = { ...submission.links, editedFromTurnId: editFrom.turnId };
            executionHistory.invalidate(workspace.path, conversation.threadId);
            state.dirty = true;
            state.latestTurn = undefined;
            for (const read of liveWorkspaceScopes)
              if (read !== liveWorkspaceScope) read().invalidateEditedHistory(workspace.path);
            publishTurnEvent(submission, {
              type: "editRolledBack",
              threadId: conversation.threadId,
              turnId: editFrom.turnId,
            });
          },
          commit,
        );
        verifyOwner();
      }
      if (openingConnection && continueFromTurnId !== undefined) {
        const source = state.latestTurn;
        if (
          !source ||
          source.workspace !== workspace ||
          source.threadId !== conversation.threadId ||
          source.turnId !== continueFromTurnId
        )
          throw new Error(unsafeContinuation);
        if (
          conversation.history.some(
            (turn) =>
              turn.threadId === source.threadId &&
              turn.turnId === source.turnId &&
              (turn.status === "completed" || turn.status === "failed"),
          )
        )
          revokeContinuation(source);
        const last = conversation.history.at(-1);
        if (
          workspace.kind !== "projectless" &&
          source.interrupted &&
          (!last || (last.turnId === source.turnId && last.status === "unknown"))
        ) {
          // Missing evidence cannot authorize this send or be reused on manual retry.
          retired.add(conversation);
          throw new Error(unsafeContinuation);
        }
        if (
          !source.interrupted ||
          last?.threadId !== source.threadId ||
          last.turnId !== continueFromTurnId ||
          last.status !== "interrupted"
        ) {
          source.interrupted = false;
          throw new Error("只能继续当前会话最近一次中断的回合。");
        }
      }
      if (!existing && id === null) {
        // A verified engine ID is only public after the host owns and persists the route.
        publishTurnEvent(submission, { type: "thread", threadId: conversation.threadId });
        verifyOwner();
      }
      // The caller verifies ownership in this synchronous segment before claiming.
      const claimQueuedDispatch = () => {
        if (!dispatch || !queuedDispatch) return;
        const { row, after } = dispatch;
        queuedDispatch.claim();
        if (after) {
          publish?.({
            workspacePath: workspace.path,
            requestId: row.id,
            event: { type: "queuedMessageStarting", origin: row.origin, after },
          });
          verifyOwner();
        }
        queuedDispatch.finishClaim(after !== undefined);
        observeExecutionQueue(options.readExecutionObserver, "dispatched", row, submission);
      };
      if (dispatch && !computerSelected && !attachments.length) {
        verifyOwner();
        claimQueuedDispatch();
      }
      // Provider and tool activity for richer inputs need not be fully visible
      // in the raw response stream. Only ordinary read-only text can be a source.
      if (
        mode === "read-only" &&
        continueFromTurnId === undefined &&
        text !== CONTINUE_PROMPT &&
        images.length === 0 &&
        attachments.length === 0 &&
        !resourceInputs?.length &&
        turnOptions?.collaborationMode === undefined &&
        !turnOptions?.review
      )
        submission.recovery = observeRecoverySource(conversation.threadId);
      if (continueFromTurnId !== undefined) {
        // This claim is provider-independent and irreversible once sendMessage
        // could reach turn/start. Validation errors above do not consume it.
        if (workspace.kind !== "projectless")
          store?.claimContinuation(conversation.threadId, continueFromTurnId);
        let threads = continuationClaims.get(workspace);
        if (!threads) continuationClaims.set(workspace, (threads = new Map()));
        let turns = threads.get(conversation.threadId);
        if (!turns) threads.set(conversation.threadId, (turns = new Set()));
        turns.add(continueFromTurnId);
        submission.links = { ...submission.links, continuesTurnId: continueFromTurnId };
      }
      if (turnOptions?.review) assertReviewEnabled(workspace.path);
      if (computerSelected) {
        await conversation.sendMessage(
          text,
          images,
          turnOptions,
          resourceInputs,
          !editFrom ? commit : undefined,
          attachments,
          () => {
            verifyOwner();
            // No awaits between this claim and turn/start. Preparation can revoke selection.
            claimQueuedDispatch();
            state.dirty = true;
            startAttempted = true;
          },
        );
      } else if (attachments.length) {
        await conversation.sendMessage(
          text,
          images,
          turnOptions,
          resourceInputs,
          async () => {
            await commit?.();
            verifyOwner();
            // Reading the catalog can outlast a grant change. Keep the independent
            // last permission check before consuming a prepared attachment row.
            assertFullAccessAvailable(mode, options.fullAccessAvailable);
            if (dispatch && mode === "full-access" && options.fullAccessAvailable) {
              // Do not carry ownership across the permission callback.
              verifyOwnedRoute();
            }
            // The files have been prepared. Consume the durable row only as the
            // engine becomes able to start the turn.
            claimQueuedDispatch();
            state.dirty = true;
            startAttempted = true;
          },
          attachments,
        );
      } else {
        state.dirty = true;
        startAttempted = true;
        if (commit && !editFrom)
          await conversation.sendMessage(text, images, turnOptions, resourceInputs, commit);
        else if (resourceInputs?.length)
          await conversation.sendMessage(text, images, turnOptions, resourceInputs);
        else if (turnOptions) await conversation.sendMessage(text, images, turnOptions);
        else if (images.length) await conversation.sendMessage(text, images);
        else await conversation.sendMessage(text);
      }
      sealTerminal(submission);
      succeeded = true;
    } catch (error) {
      if (
        error instanceof ConfirmedTurnFailure &&
        submission.turnId !== undefined &&
        submission.conversation
      )
        recordOwnedTerminal(submission, {
          type: "failed",
          threadId: submission.conversation.threadId,
          turnId: submission.turnId,
          durationMs: error.durationMs,
        });
      let recoveryStatus: RecoveryStatus | undefined;
      if (error instanceof LostTurnReceipt) {
        sealTerminal(submission, false);
        // Without a bound start, an observation cannot identify this submission.
        recoveryStatus =
          (submission.turnId === undefined ? undefined : error.observed) ?? "unknown";
        const connection = submission.conversation;
        const tid = connection?.threadId;
        if (connection) {
          if (workspace.kind === "projectless" && ownsSubmission(submission))
            await retireScratchConnection(workspace, connection);
          else retired.add(connection);
        }
        // No turn/start receipt: never attribute the most recent persisted turn to
        // this send, even if its text, timestamp or tool invocation matches.
        if (
          !error.observed &&
          submission.terminal !== "conflict" &&
          submission.turnId &&
          tid &&
          isCodexThreadId(tid) &&
          store &&
          workspace.kind !== "projectless" &&
          ownsSubmission(submission)
        ) {
          try {
            const { threadId, catalog } = readOwnedRoute(workspace);
            if (threadId === tid && catalog) {
              rejectArchivedRoute(catalog, tid);
              recoveryStatus = await readProjectTurnOutcome(
                workspace.path,
                options.binary,
                AbortSignal.any([historyOwner.signal, AbortSignal.timeout(8000)]),
                tid,
                submission.turnId,
                catalog.threads.some((row) => row.id === tid),
                catalog.threads.map((row) => row.id),
              );
            }
          } catch {
            /* Missing or untrusted history is not proof of a failed send. */
          }
        }
      }
      if (recoveryStatus !== undefined && ownsSubmission(submission)) {
        if (
          submission.turnId !== undefined &&
          (recoveryStatus === "completed" ||
            recoveryStatus === "interrupted" ||
            recoveryStatus === "failed")
        )
          submission.recoveredTerminal = recoveryStatus;
        if (hasExecutionTerminalConflict(submission.terminal, submission.recoveredTerminal)) {
          revokeConflictingTerminal(submission);
          recoveryStatus = "unknown";
        }
        emitExecutionObservation(
          options.readExecutionObserver,
          submission,
          "reconciled",
          undefined,
          recoveryStatus === "unknown" ? "unknown" : (submission.recoveredTerminal ?? "unknown"),
        );
      } else if (submission.terminal === undefined && ownsSubmission(submission)) {
        emitExecutionObservation(
          options.readExecutionObserver,
          submission,
          "terminal",
          undefined,
          startAttempted ? "unknown" : "rejected",
        );
      }
      // Conflicting live evidence is not an invitation to reconcile through history.
      if (submission.terminal === "conflict") recoveryStatus = "unknown";
      if (
        (continueFromTurnId !== undefined || recoveryStatus !== undefined) &&
        startAttempted &&
        submission.conversation &&
        workspace.kind !== "projectless"
      ) {
        // A lost receipt must not let later sends inherit a suspect transport.
        retired.add(submission.conversation);
        void submission.conversation.close();
      }
      let failure = error;
      if (dispatch && queuedDispatch && !startAttempted) {
        const announcePause = Boolean(dispatch.after && ownsSubmission(submission));
        const rollback = queuedDispatch.rollback(announcePause);
        if (rollback === "failed") {
          failure = new Error("消息未发送，也未能恢复到暂停队列。");
        } else if (rollback === "backup") {
          failure = new Error("消息未发送，未能确认写回日志；暂停副本仅保留在当前窗口。");
          if (ownsSubmission(submission)) publishPaused(dispatch.row, true);
        } else if (announcePause) {
          publishPaused(dispatch.row);
        }
      }
      const outcomeNotice =
        recoveryStatus === undefined ? undefined : recoveryNotice[recoveryStatus];
      const scratchMessage =
        workspace === state.exhaustedScratch
          ? `${recoveryStatus === "unknown" ? "无法核实原回合结果，消息可能已送达。请核对实际操作，不会自动重试。" : (outcomeNotice ?? "")}${newLocalChatRequired}`
          : undefined;
      if (!submission.requestId) throw scratchMessage ? new Error(scratchMessage) : failure;
      if (editReverted || error instanceof UnconfirmedEditRevert) {
        state.hydrated = false;
        state.latestTurn = undefined;
      }
      if (error instanceof UnconfirmedEditRevert)
        for (const read of liveWorkspaceScopes)
          if (read !== liveWorkspaceScope) read().invalidateEditedHistory(workspace.path);
      if (ownsSubmission(submission)) {
        const rejectedBeforeSend =
          !startAttempted &&
          !editReverted &&
          !(error instanceof UnconfirmedEditRevert) &&
          (submission.origin === "mobile" ||
            failure instanceof ComputerSelectionUnavailable ||
            failure instanceof ConversationProviderMismatch ||
            attachments.length > 0);
        publish?.({
          requestId: submission.requestId,
          workspacePath: workspace.path,
          event: {
            type: "error",
            ...(rejectedBeforeSend && { submissionRejected: true as const }),
            ...(failure instanceof ConfirmedTurnFailure && {
              confirmedFailure: true as const,
              ...(failure.durationMs !== undefined && { durationMs: failure.durationMs }),
              ...(failure.failureKind && { failureKind: failure.failureKind }),
            }),
            ...(recoveryStatus !== undefined ? { recoveryStatus } : {}),
            ...(submission.terminal === "conflict" && { [terminalConflict]: true }),
            message:
              (editReverted
                ? `历史已回退。替换消息${startAttempted ? "未确认完成" : "未发送"}，请重新加载会话。 `
                : "") +
              (scratchMessage ??
                outcomeNotice ??
                (continueFromTurnId !== undefined && startAttempted
                  ? "未能确认继续请求的结果；不会自动重试。请先核对结果。"
                  : workspace.kind === "projectless" &&
                      continueFromTurnId === undefined &&
                      !(failure instanceof ConfirmedTurnFailure) &&
                      !(failure instanceof ComputerSelectionUnavailable)
                    ? "本地聊天失败，无法确认引擎状态。"
                    : failure instanceof Error
                      ? failure.message
                      : String(failure))),
          },
        });
      }
    } finally {
      if (
        submission.conversation &&
        (editFrom ||
          (conversationRoutes.get(submission.conversation)?.computerUsed
            ? !succeeded
            : mode !== "read-only"))
      ) {
        retired.add(submission.conversation);
        if (editFrom) await submission.conversation.close().catch(() => {});
        else void submission.conversation.close();
      }
      if (editFrom) editingProjects.delete(workspace.path);
      finishSubmission(submission, succeeded);
    }
  }
  return { start };
}
