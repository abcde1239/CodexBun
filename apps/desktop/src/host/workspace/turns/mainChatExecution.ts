import type { WorkspaceRuntime } from "../lanes/runtime.ts";
import { computerInstruction } from "../../tools/computer/windowRequest.ts";
import { LostTurnReceipt, recoveryNotice } from "../../codex/turns/turnReconciliation.ts";
import type { RecoveryStatus } from "@shared/conversation/conversation.ts";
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
import { submissionAttachmentDisplay } from "./turnCommands.ts";
import type { DurableQueueRow } from "@shared/conversation/queueRecovery.ts";
import { validQueueId } from "./messageQueue.ts";
import { CONTINUE_PROMPT } from "@shared/conversation/conversation.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import { assertFullAccessAvailable, type SendPolicy } from "../../codex/turns/permissionAdapter.ts";
import { engineOverrideArgs } from "../../codex/runtime/engineOverrides.ts";
import { projectHasOperation } from "../projects/projectTools.ts";
import { rejectArchivedRoute } from "../threads/threadCatalog.ts";
import { UnconfirmedEditRevert } from "../../codex/turns/editResend.ts";
import type { Conversation, Submission } from "./mainChatSubmission.ts";
import { editingProjects, liveWorkspaceScopes } from "../lanes/workspaceScopes.ts";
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
  recoveredQueueId?: string;
  selectedComputerInstruction?: string;
};

export function createMainChatExecution({
  state,
  requireLiveScratch,
  store,
  ownedThreadId,
  queue,
  recoveryProject,
  computerWindowAvailable,
  previews,
  ownsSubmission,
  publish,
  options,
  threadCatalog,
  historyOwner,
  engineCwd,
  retired,
  conversationRoutes,
  retireScratchConnection,
  newLocalChatRequired,
  composerHandles,
  connect,
  liveWorkspaceScope,
  publishTurnEvent,
  assertReviewEnabled,
}: WorkspaceRuntime) {
  const continuationClaims = new WeakMap<Workspace, Map<string, Set<string>>>();

  // Validate and reserve synchronously, including while opening the engine for the first turn.
  function start({
    text,
    requestId,
    images: inputImages,
    attachments = [],
    options: turnOptions,
    mode = "read-only",
    continueFromTurnId,
    recoveredQueueId,
    agentsConcurrencyLimit,
    resourceHandles,
    editFrom,
    origin,
    commit,
    resourceOffsets,
    selectedComputerInstruction,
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
    }
    if (editFrom) editingProjects.add(workspace.path);
    state.active = submission;
    const row = submission.dispatch?.row;
    return row
      ? run(submission, row.text, row.images, row.options, mode, row.attachments)
      : run(submission, text, images, turnOptions, mode, attachments);
  }

  function finishSubmission(submission: Submission, succeeded: boolean) {
    submission.computerTurn?.close();
    if (state.active !== submission) return;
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
          workspace,
          requestId: entry.id,
          dispatch: { row: entry, after },
          ...(queue.computerFor(entry) && {
            computerInstruction: computerInstruction(entry.text),
          }),
        };
        // Transfer the reservation without a gap for navigation or a competing send.
        state.active = next;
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

  function publishPaused(row: DurableQueueRow) {
    publish?.({
      workspacePath: row.origin.workspacePath,
      requestId: row.id,
      event: { type: "queuedMessageAbandoned", origin: row.origin },
    });
  }

  async function run(
    submission: Submission,
    text: string,
    images: string[],
    turnOptions?: TurnOptions,
    mode: SendPolicy = "read-only",
    attachments: ComposerFileAttachment[] = [],
  ) {
    if (options.onFirstText) submission.firstTextStart = performance.now();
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
      const id = ownedThreadId(workspace);
      if (
        id !== (existing?.threadId ?? submission.resume?.id ?? null) ||
        (submission.resume && submission.resume.id !== id)
      ) {
        state.hydrated = false;
        throw new Error("A saved thread is available; reload workspace history before sending");
      }
      if (store && workspace.kind !== "projectless") {
        const catalog = store.projectThreads(workspace.path);
        rejectArchivedRoute(catalog, id);
        if ((!existing || editFrom) && id && !catalog.threads.some((row) => row.id === id)) {
          await threadCatalog
            .verifyDiscoveredThread(workspace.path, id, historyOwner.signal)
            .catch((cause) => {
              if (editFrom || !isCodexThreadId(id)) throw cause;
              return verifySpawnedProjectThread(
                workspace.path,
                options.binary,
                historyOwner.signal,
                id,
                catalog.threads.map((row) => row.id),
              );
            });
          if (!ownsSubmission(submission) || ownedThreadId(workspace) !== id)
            throw new Error("Workspace conversation is no longer active");
        }
      }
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
        const historyIsInert =
          workspace.kind === "projectless" ||
          (await readRecoveryTail(
            engineCwd(workspace),
            options.binary,
            historyOwner.signal,
            id,
            continueFromTurnId,
          ));
        if (
          !historyIsInert ||
          !source.recovery?.isInertInterrupted(continueFromTurnId) ||
          !ownsSubmission(submission) ||
          state.session !== existing ||
          state.controller !== sendingOwner ||
          sendingOwner?.signal.aborted ||
          state.latestTurn !== source ||
          ownedThreadId(workspace) !== id
        )
          throw new Error(unsafeContinuation);
      }
      const providerChanged = existing?.providerSelectionChanged?.() === true;
      const existingRoute = existing && conversationRoutes.get(existing);
      // Recipient grants never cross a physical connection. Preserve a chat's
      // verified connection for ordinary and selected turns with the same policy.
      const reuseComputerConnection =
        existingRoute &&
        (computerSelected || existingRoute.computerUsed) &&
        mode === existingRoute.mode &&
        submission.agentsConcurrencyLimit === existingRoute.agentsConcurrencyLimit &&
        existingRoute.engineOverridesKey ===
          JSON.stringify(engineOverrideArgs(options.readEngineOverrides?.()));
      const renew =
        existing &&
        (editFrom ||
          (!reuseComputerConnection &&
            (computerSelected || existingRoute?.computerUsed || mode !== "read-only")) ||
          retired.has(existing) ||
          existing.isDisconnected?.() ||
          providerChanged);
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
      const openingConnection = renew || !existing;
      const verifyProviderSelection = (candidate: Conversation) => {
        if (candidate.providerSelectionChanged?.())
          throw new ConversationProviderMismatch("供应商设置刚刚更新，请重新发送。");
        candidate.assertProviderModel?.(turnOptions?.model);
      };
      const conversation = await connect(
        workspace,
        openingConnection ? (id ?? undefined) : undefined,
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
      const verifyOwner = () => {
        assertFullAccessAvailable(mode, options.fullAccessAvailable);
        verifyComputerSelection();
        if (
          !ownsSubmission(submission) ||
          state.session !== conversation ||
          state.controller?.signal.aborted ||
          ownedThreadId(workspace) !== conversation.threadId
        )
          throw new Error("Workspace conversation is no longer active");
      };
      submission.conversation = conversation;
      verifyOwner();
      const route = conversationRoutes.get(conversation);
      if (route && computerSelected) route.computerUsed = true;
      if (!openingConnection) verifyProviderSelection(conversation);
      if (store && workspace.kind !== "projectless")
        rejectArchivedRoute(store.projectThreads(workspace.path), conversation.threadId);
      const commit =
        submission.commit &&
        (async () => {
          await submission.commit!();
          verifyOwner();
          if (store && workspace.kind !== "projectless")
            rejectArchivedRoute(store.projectThreads(workspace.path), conversation.threadId);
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
            rejectArchivedRoute(store.projectThreads(workspace.path), conversation.threadId);
          },
          () => {
            editReverted = true;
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
        const last = conversation.history.at(-1);
        if (last?.turnId !== continueFromTurnId || last?.status !== "interrupted") {
          if (state.latestTurn) state.latestTurn.interrupted = false;
          throw new Error("只能继续当前会话最近一次中断的回合。");
        }
      }
      if (!existing && id === null) {
        // A verified engine ID is only public after the host owns and persists the route.
        publishTurnEvent(submission, { type: "thread", threadId: conversation.threadId });
        verifyOwner();
      }
      const claimQueuedDispatch = () => {
        if (!dispatch || !queuedDispatch) return;
        verifyOwner();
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
      };
      if (!computerSelected && !attachments.length) claimQueuedDispatch();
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
            if (store && workspace.kind !== "projectless")
              rejectArchivedRoute(store.projectThreads(workspace.path), conversation.threadId);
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
            if (store && workspace.kind !== "projectless")
              rejectArchivedRoute(store.projectThreads(workspace.path), conversation.threadId);
            assertFullAccessAvailable(mode, options.fullAccessAvailable);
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
      succeeded = true;
    } catch (error) {
      let recoveryStatus: RecoveryStatus | undefined;
      if (error instanceof LostTurnReceipt) {
        recoveryStatus = error.observed ?? "unknown";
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
          submission.turnId &&
          tid &&
          isCodexThreadId(tid) &&
          store &&
          workspace.kind !== "projectless" &&
          ownsSubmission(submission)
        ) {
          try {
            const catalog = store.projectThreads(workspace.path);
            rejectArchivedRoute(catalog, tid);
            if (ownedThreadId(workspace) === tid) {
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
        if (!queuedDispatch.rollback(announcePause))
          failure = new Error("消息未发送，也未能恢复到暂停队列。");
        else if (announcePause) publishPaused(dispatch.row);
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
