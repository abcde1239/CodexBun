import { conversationInstructions } from "../turns/conversationInstructions.ts";
import { shortTitle } from "../threads/store/catalog.ts";
import {
  assertAttachableParent,
  assertAttachedThread,
} from "../../codex/threads/attachedThreads.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { LostTurnReceipt, recoveryNotice } from "../../codex/turns/turnReconciliation.ts";
import { releaseResources } from "../../platform/storage/resourceCleanup.ts";
import {
  openConversation,
  type ConversationOptions,
  type TakeSupplementalTurnTerminal,
} from "../../codex/client/conversation.ts";
import {
  ComputerSelectionUnavailable,
  ConfirmedTurnFailure,
} from "../../codex/turns/turnFailure.ts";
import { DesktopToolError } from "../../platform/toolContract.ts";
import { engineOverrideArgs } from "../../codex/runtime/engineOverrides.ts";
import { validateFileAttachments } from "@shared/composer/attachmentInput.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import {
  SIDE_CHAT_PROMPT_LIMIT,
  type SideChatProgress,
  type SideChatRequest,
  type SideChatResult,
  type SideChatApproval,
  type SideChatQuestion,
} from "@shared/conversation/sidechat.ts";
import type {
  AnsweredQuestion,
  ComputerApprovalClosed,
  AnswerPlanQuestion,
  ConversationEvent,
  DecideCommandApproval,
  DecideFileApproval,
  DesktopConversationEvent,
  GeneratedArtifactEvent,
} from "@shared/conversation/conversation.ts";
import {
  assertFullAccessAvailable,
  resolveSendPolicy,
  type SendPolicy,
} from "../../codex/turns/permissionAdapter.ts";
import {
  hasExecutionTerminalConflict,
  observeExecutionTerminal,
  readExecutionRecord,
  type ExecutionRecordSource,
} from "../../orchestration/execution/executionRecord.ts";
import {
  observeExecutionEvent,
  type MutableExecutionObservation,
} from "../../orchestration/execution/observeExecutionEvent.ts";
import { readHistoryChildCompletion } from "../../codex/threads/history.ts";
import { createExecutionHistory } from "../../orchestration/execution/executionHistory.ts";
import {
  beginApprovalChoice,
  emitExecutionObservation,
  observeExecutionActivity,
  type ReadExecutionObserver,
} from "../../orchestration/execution/observation.ts";
import { collectReply, collectSideChatSummary } from "./reply.ts";

type SideTools = Pick<ConversationOptions, "desktopConsent" | "desktopTools" | "computerTool"> & {
  selectedComputerContext?: NonNullable<
    ConversationOptions["instructions"]
  >["selectedComputerContext"];
  computerEligible?: () => boolean;
  decideComputer?: (answer: DecideCommandApproval) => boolean;
  closeComputer?: () => void;
};
type SideContext = {
  mode: SendPolicy;
  current: (threadId: string, turnId?: string) => boolean;
  currentThread: () => string | undefined;
  emit(event: ConversationEvent): void;
  signal: AbortSignal;
};

function createSession(
  {
    binary,
    onUsage,
    onProgress,
    onFirstText,
    fullAccessAvailable,
    readEngineOverrides,
    artifactReceipts,
    attachmentDirectory,
    readExecutionObserver,
    publish,
  }: SideChatOptions,
  parentThreadId?: string,
  restoredThreadId?: string,
) {
  let session: ReturnType<typeof startSession> | undefined;
  let threadId = restoredThreadId;
  const summary = collectSideChatSummary();
  const executionHistory = createExecutionHistory(readHistoryChildCompletion, 16);
  const approvals = new Map<string, SideChatApproval>();
  let active:
    | {
        execution: MutableExecutionObservation &
          Pick<ExecutionRecordSource, "origin" | "workspace" | "requestId"> & {
            recoveredTerminal?: ExecutionRecordSource["recoveredTerminal"];
          };
        takeSupplementalTerminal?: TakeSupplementalTurnTerminal;
        terminalEvent?: Extract<ConversationEvent, { type: "completed" | "interrupted" }>;
        connection?: import("@shared/conversation/conversation.ts").TurnConnection;
        reply: ReturnType<typeof collectReply>;
        generatedArtifacts: GeneratedArtifactEvent[];
        questions: Map<string, SideChatQuestion>;
        answeredQuestions: Map<string, AnsweredQuestion>;
        computerApprovalReceipts: Map<string, ComputerApprovalClosed>;
        interrupted: boolean;
        tools?: SideTools;
        computerSelected: boolean;
        requestId?: string;
        turnId?: string;
        conversation?: Awaited<ReturnType<typeof openConversation>>;
        progress(threadId: string, turnId: string, immediate?: boolean): void;
        cancel(): void;
      }
    | undefined;
  let closing: Promise<void> | undefined;
  let retiring: Promise<void> | undefined;
  let closed = false;
  let detached = false;

  function startSession(
    request: SideChatRequest,
    mode: ReturnType<typeof resolveSendPolicy>,
    initialTurn: NonNullable<typeof active>,
    configure?: (context: SideContext) => SideTools,
    useProviderDefault?: boolean,
  ) {
    const { workspacePath } = request;
    const controller = new AbortController();
    function bindTools(
      next: SideChatRequest,
      turn: NonNullable<typeof active>,
      configure?: (context: SideContext) => SideTools,
    ) {
      const current = (candidate: string, turnId?: string): boolean =>
        turn === active &&
        !!turn.conversation &&
        !controller.signal.aborted &&
        session?.controller === controller &&
        candidate === threadId &&
        (turnId === undefined || turnId === turn.turnId);
      const tools = configure?.({
        mode,
        current,
        currentThread: () => (threadId && current(threadId) ? threadId : undefined),
        signal: controller.signal,
        emit: (event) => {
          if (turn === active) onEvent(event, "tool");
        },
      });
      if (next.computerUse && !tools?.computerTool) throw new Error("侧聊电脑操控不可用。");
      turn.tools = tools;
      return tools;
    }
    // App Server retains the registered specs. Each invocation resolves the
    // current turn's own handler, never the request that opened the connection.
    const currentTools = () =>
      session?.controller === controller && !controller.signal.aborted ? active?.tools : undefined;
    const tools = bindTools(request, initialTurn, configure);
    function computerSelected() {
      if (!active?.computerSelected) return false;
      const bound = currentTools();
      if (!tools?.computerTool || !bound?.computerTool || !bound.computerEligible?.())
        throw new ComputerSelectionUnavailable();
      return true;
    }
    function forwardTool(kind: "desktopTools" | "computerTool") {
      const registration = tools?.[kind];
      if (!registration) return;
      const forwarded: typeof registration = {
        specs: registration.specs,
        async call(call, signal) {
          const handler = currentTools()?.[kind];
          if (!handler) throw new DesktopToolError("not_allowed");
          return handler.call(call, signal);
        },
      };
      return forwarded;
    }
    const engineOverrides = readEngineOverrides?.();
    const engineOverridesKey = JSON.stringify(engineOverrideArgs(engineOverrides));
    const timeout = new Error("侧聊连接超时，消息未发送。请重试。");
    const expired = Promise.withResolvers<never>();
    const deadline = setTimeout(() => {
      expired.reject(timeout);
      controller.abort(timeout);
    }, 45_000);
    const opening: ReturnType<typeof openConversation> = Promise.race([
      expired.promise,
      openConversation({
        instructions: {
          ...conversationInstructions,
          selectedComputerContext: (boundTools) =>
            currentTools()?.selectedComputerContext?.(boundTools),
        },
        workspace: workspacePath,
        binary,
        onUsage,
        mode,
        resumeThreadId: threadId,
        ...(parentThreadId && { attachedToThreadId: parentThreadId }),
        ...(parentThreadId &&
          !threadId && { initialThreadName: shortTitle(1, request.text.trim() || "侧边聊天") }),
        useProviderDefault,
        requireCanonicalWorkspace: request.conversationId !== undefined,
        fullAccessAvailable,
        engineOverrides,
        artifactReceipts,
        attachmentDirectory,
        signal: controller.signal,
        enableDefaultQuestions:
          onProgress && request.conversationId
            ? () =>
                session?.controller === controller &&
                !controller.signal.aborted &&
                Boolean(active?.requestId && active.conversation && !active.interrupted)
            : undefined,
        enableFileApprovals:
          publish && request.conversationId ? () => Boolean(active?.requestId) : false,
        desktopTools: forwardTool("desktopTools"),
        computerTool: forwardTool("computerTool"),
        ...(tools?.desktopConsent && {
          desktopConsent: (...args) =>
            currentTools()?.desktopConsent?.(...args) ?? Promise.resolve(false),
        }),
        computerSelected,
        supplementalTurnTerminalEvidence: true,
        onEvent: (event, takeSupplementalTerminal) =>
          onEvent(event, "conversation", takeSupplementalTerminal),
      }).then(async (conversation) => {
        if (controller.signal.reason !== timeout) return conversation;
        await conversation.close().catch(() => {});
        throw timeout;
      }),
    ]).finally(() => clearTimeout(deadline));
    function onEvent(
      event: ConversationEvent,
      source: "conversation" | "tool",
      takeSupplementalTerminal?: TakeSupplementalTurnTerminal,
    ) {
      if (
        source === "tool" &&
        (event.type === "turn" ||
          event.type === "delta" ||
          event.type === "message" ||
          event.type === "completed" ||
          event.type === "interrupted")
      )
        return;
      const turn = active;
      if (
        controller.signal.aborted ||
        !turn ||
        session?.controller !== controller ||
        !("threadId" in event) ||
        event.threadId !== threadId ||
        !("turnId" in event) ||
        (source === "tool" && (!turn.execution.turnId || turn.execution.turnId !== event.turnId)) ||
        (turn.turnId && turn.turnId !== event.turnId)
      ) {
        takeSupplementalTerminal?.();
        return;
      }
      if (source === "conversation") turn.turnId = event.turnId;
      const observed =
        source === "conversation" ||
        event.type === "commandApprovalRequested" ||
        event.type === "commandApprovalClosed" ||
        event.type === "fileApprovalRequested" ||
        event.type === "fileApprovalClosed"
          ? observeExecutionEvent(turn.execution, event)
          : undefined;
      if (observed === "bound")
        emitExecutionObservation(readExecutionObserver, turn.execution, "accepted");
      else if (observed === "firstText")
        emitExecutionObservation(
          readExecutionObserver,
          turn.execution,
          "firstText",
          turn.execution.firstTextMs,
        );
      else if (
        source === "conversation" ||
        event.type === "commandApprovalRequested" ||
        event.type === "commandApprovalClosed"
      )
        observeExecutionActivity(readExecutionObserver, turn.execution, event);
      if (takeSupplementalTerminal) {
        if (observed === "terminal") turn.takeSupplementalTerminal = takeSupplementalTerminal;
        else takeSupplementalTerminal();
      }
      const connectionChanged = !!turn.connection || event.type === "connection";
      turn.connection = event.type === "connection" ? event.connection : undefined;
      summary.observe(event);
      if (observed === "firstText" && onFirstText) {
        const {
          threadId,
          turn: receipt,
          host: { firstTextMs },
        } = readExecutionRecord(turn.execution);
        if (threadId !== undefined && receipt && firstTextMs !== undefined)
          onFirstText(threadId, receipt.id, firstTextMs);
      }
      if (event.type === "message" || event.type === "delta") {
        turn.reply.update(event.itemId, event.text, event.type === "delta");
      }
      if (event.type === "generatedArtifact") {
        turn.generatedArtifacts.push(event);
        publishApproval(event);
      }
      if (event.type === "commandApprovalRequested" || event.type === "fileApprovalRequested") {
        approvals.set(event.approvalKey, event);
        publishApproval(event);
      } else if (event.type === "commandApprovalClosed" || event.type === "fileApprovalClosed") {
        approvals.delete(event.approvalKey);
        if (event.type === "commandApprovalClosed" && event.computerApprovalReceipt) {
          turn.computerApprovalReceipts.set(event.approvalKey, event);
          if (turn.computerApprovalReceipts.size > 32)
            turn.computerApprovalReceipts.delete(
              turn.computerApprovalReceipts.keys().next().value!,
            );
        }
        publishApproval(event);
      }
      if (
        parentThreadId &&
        (event.type === "planQuestionRequested" || event.type === "planQuestionClosed")
      )
        publishApproval(event);
      if (event.type === "planQuestionRequested") turn.questions.set(event.questionKey, event);
      else if (event.type === "planQuestionClosed") {
        const pending = turn.questions.get(event.questionKey);
        if (pending?.itemId === event.itemId) turn.questions.delete(event.questionKey);
        if (event.answered?.itemId === event.itemId)
          turn.answeredQuestions.set(event.itemId, event.answered);
      }
      if (event.type === "interrupted") turn.interrupted = true;
      if (event.type === "turn" || event.type === "interrupted" || event.type === "completed") {
        const { threadId, turn: receipt } = readExecutionRecord(turn.execution);
        if (threadId !== undefined && receipt) {
          const { id: turnId, status, durationMs } = receipt;
          if (event.type === "turn") publishApproval({ ...event, threadId, turnId });
          else if (status === event.type)
            // Keep the first wire event, but publish it only after sealing supplemental evidence.
            turn.terminalEvent = {
              type: status,
              threadId,
              turnId,
              ...(durationMs === null ? {} : { durationMs }),
            };
        }
      }
      if (
        connectionChanged ||
        request.conversationId ||
        event.type === "message" ||
        event.type === "delta" ||
        event.type === "generatedArtifact"
      )
        turn.progress(
          event.threadId,
          event.turnId,
          connectionChanged ||
            "approvalKey" in event ||
            "questionKey" in event ||
            event.type === "generatedArtifact",
        );
      function publishApproval(event: ConversationEvent) {
        if (request.conversationId && turn?.requestId)
          publish?.({
            workspacePath,
            requestId: turn.requestId,
            event,
            sideChat: true,
            ...(parentThreadId && { sideParent: parentThreadId }),
          });
      }
    }
    return {
      workspacePath,
      controller,
      opening,
      mode,
      computerUsed: false,
      engineOverridesKey,
      bindTools,
      computerSelected,
    };
  }

  function retire(old: NonNullable<typeof session>) {
    session = undefined;
    // Reset must still find the old transport after it stops being eligible for sends.
    const cleanup = old.opening
      .then((conversation) => conversation.close())
      .finally(() => {
        retiring = undefined;
      });
    retiring = cleanup;
    old.controller.abort();
    return cleanup;
  }

  function readLoadedExecution(path: string, targetThreadId: string, turnId: string) {
    if (closed || threadId !== targetThreadId) return;
    return executionHistory.read(path, targetThreadId, turnId, active?.execution);
  }

  function busy() {
    return Boolean(active || closing || retiring);
  }

  async function send(
    request: SideChatRequest,
    configure?: (context: SideContext) => SideTools,
    confirmOwner?: () => void,
  ): Promise<SideChatResult> {
    const { workspacePath, text, options, requestId, conversationId, expectedThreadId } = request;
    const mode = resolveSendPolicy(request.permissionMode);
    assertFullAccessAvailable(mode, fullAccessAvailable);
    if (
      request.parentThreadId !== parentThreadId ||
      (expectedThreadId !== undefined && expectedThreadId !== (threadId ?? null)) ||
      (mode !== "read-only" && (!requestId || expectedThreadId === undefined || !conversationId))
    )
      throw new Error("侧聊已切换，未发送消息。");
    if (
      request.computerUse !== undefined &&
      (request.computerUse !== true ||
        !conversationId ||
        !requestId ||
        expectedThreadId === undefined)
    )
      throw new Error("当前侧聊未就绪，无法发起电脑任务。");
    if (options?.review || options?.collaborationMode) throw new Error("侧聊仅支持普通消息。");
    if (closed) throw new Error("侧聊窗口已关闭。");
    if (busy()) throw new Error("侧聊正忙，请稍后重试。");
    const images = validateImageInputs(request.images);
    const attachments = validateFileAttachments(request.attachments);
    if (
      !workspacePath ||
      typeof text !== "string" ||
      (!text.trim() && !images.length && !attachments.length)
    )
      throw new Error("请输入侧聊消息。");
    if (text.length > SIDE_CHAT_PROMPT_LIMIT) throw new Error("侧聊消息过长，请缩短后重试。");
    if (session && session.workspacePath !== workspacePath) throw new Error("侧聊项目已改变。");
    if (
      requestId !== undefined &&
      (typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId))
    )
      throw new Error("侧聊请求标识无效。");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastPush = -Infinity;
    const turn: NonNullable<typeof active> = {
      requestId,
      execution: {
        origin: "sidechat",
        workspace: { path: workspacePath },
        requestId,
        firstTextStart: performance.now(),
      },
      reply: collectReply(),
      generatedArtifacts: [],
      questions: new Map(),
      answeredQuestions: new Map(),
      computerApprovalReceipts: new Map(),
      interrupted: false,
      computerSelected: request.computerUse === true,
      progress(threadId, turnId, immediate) {
        if (!requestId || !onProgress) return;
        if (timer !== undefined) {
          if (!immediate) return;
          clearTimeout(timer);
        }
        const push = () => {
          timer = undefined;
          if (active !== turn) return;
          lastPush = performance.now();
          onProgress({
            workspacePath,
            requestId,
            threadId,
            turnId,
            text: turn.reply.text(),
            ...(turn.connection && { connection: turn.connection }),
            ...(turn.generatedArtifacts.length && {
              generatedArtifacts: [...turn.generatedArtifacts],
            }),
            ...(conversationId && {
              conversationId,
              approvals: [...approvals.values()],
              questions: [...turn.questions.values()],
              answeredQuestions: [...turn.answeredQuestions.values()],
              ...(turn.computerApprovalReceipts.size && {
                computerApprovalReceipts: [...turn.computerApprovalReceipts.values()],
              }),
              summary: summary.snapshot(),
            }),
          });
        };
        const delay = lastPush + 40 - performance.now();
        if (immediate || delay <= 0) push();
        else timer = setTimeout(push, delay);
      },
      cancel() {
        clearTimeout(timer);
      },
    };
    detached = false;
    active = turn;
    emitExecutionObservation(readExecutionObserver, turn.execution, "submitted");
    let lostReceipt = false;
    let succeeded = false;
    try {
      const old = session;
      const current = await old?.opening;
      const providerChanged = current?.providerSelectionChanged?.() === true;
      const reuseComputerConnection =
        old &&
        (request.computerUse || old.computerUsed) &&
        old.mode === mode &&
        old.engineOverridesKey === JSON.stringify(engineOverrideArgs(readEngineOverrides?.()));
      const renew =
        old &&
        ((!reuseComputerConnection &&
          (request.computerUse || old.computerUsed || mode !== "read-only")) ||
          old.mode !== mode ||
          current?.isDisconnected?.() ||
          providerChanged);
      if (active !== turn || closed) throw new Error("侧聊已重置。");
      if (old && renew) {
        await retire(old);
        if (active !== turn || closed) throw new Error("侧聊已重置。");
      }
      if (!session && parentThreadId) {
        confirmOwner?.();
        if (threadId)
          await assertAttachedThread(workspacePath, parentThreadId, threadId, binary).catch(() => {
            throw new Error("无法确认侧聊归属，请从主会话摘要重新打开。");
          });
        else
          await assertAttachableParent(workspacePath, parentThreadId, binary).catch(() => {
            throw new Error("无法创建持久侧聊，请先保存主会话并确认 Codex CLI 支持附属会话。");
          });
        if (active !== turn || closed) throw new Error("侧聊已重置。");
        confirmOwner?.();
      }
      const reused = session;
      const owner = (session ??= startSession(request, mode, turn, configure, providerChanged));
      if (reused) owner.bindTools(request, turn, configure);
      const conversation = await owner.opening.catch((error: unknown) => {
        if (owner === session) session = undefined;
        if (
          parentThreadId &&
          !threadId &&
          error instanceof Error &&
          /no rollout found/i.test(error.message)
        )
          throw new Error("请先在主会话中发送一条消息，再创建侧聊。");
        throw error;
      });
      if (owner !== session) throw new Error("侧聊已重置。");
      if (conversation.providerSelectionChanged?.())
        throw new Error("供应商设置刚刚更新，请重新发送。");
      const newlyBound = threadId === undefined;
      threadId ??= conversation.threadId;
      turn.conversation = conversation;
      turn.execution.conversation = { threadId: conversation.threadId };
      if (newlyBound && conversationId && requestId)
        onProgress?.({ workspacePath, requestId, conversationId, threadId, text: "" });
      assertFullAccessAvailable(mode, fullAccessAvailable);
      // Live eligibility needs the bound thread, which is not available at bindTools time.
      if (owner.computerSelected()) owner.computerUsed = true;
      try {
        if (attachments.length)
          await conversation.sendMessage(text, images, options, undefined, undefined, attachments);
        else await conversation.sendMessage(text, images.length ? images : undefined, options);
      } finally {
        // Seal the adapter's evidence before releasing the turn. This never replays delivery.
        const supplemental = turn.takeSupplementalTerminal?.();
        delete turn.takeSupplementalTerminal;
        if (
          owner === session &&
          active === turn &&
          supplemental?.threadId === conversation.threadId &&
          supplemental.turnId === turn.execution.turnId
        )
          observeExecutionTerminal(turn.execution, supplemental);
      }
      if (owner !== session) throw new Error("侧聊已重置。");
      if (turn.execution.terminal === "conflict") throw new Error(recoveryNotice.unknown);
      if (turn.interrupted) throw new Error("侧聊回复已中断。");
      const modelDisplay = conversation.readModelDisplay?.();
      succeeded = true;
      return {
        text: turn.reply.text(),
        ...(turn.computerApprovalReceipts.size && {
          computerApprovalReceipts: [...turn.computerApprovalReceipts.values()],
        }),
        ...(turn.answeredQuestions.size && {
          answeredQuestions: [...turn.answeredQuestions.values()],
        }),
        ...(turn.generatedArtifacts.length && { generatedArtifacts: [...turn.generatedArtifacts] }),
        ...(modelDisplay ? { modelDisplay } : {}),
        ...(conversationId && {
          threadId:
            (threadId && turn.execution.turnId
              ? readLoadedExecution(workspacePath, threadId, turn.execution.turnId)?.threadId
              : undefined) ?? threadId,
          summary: summary.snapshot(),
        }),
      };
    } catch (error) {
      if (
        error instanceof ConfirmedTurnFailure &&
        active === turn &&
        session &&
        turn.execution.turnId !== undefined
      )
        observeExecutionTerminal(turn.execution, { type: "failed", durationMs: error.durationMs });
      if (error instanceof LostTurnReceipt && active === turn && session) {
        lostReceipt = true;
        const status =
          turn.execution.turnId === undefined ? "unknown" : (error.observed ?? "unknown");
        if (status === "completed" || status === "interrupted" || status === "failed")
          turn.execution.recoveredTerminal = status;
        const conflict = hasExecutionTerminalConflict(
          turn.execution.terminal,
          turn.execution.recoveredTerminal,
        );
        if (conflict) {
          turn.execution.terminal = "conflict";
          turn.execution.durationMs = undefined;
        }
        emitExecutionObservation(
          readExecutionObserver,
          turn.execution,
          "reconciled",
          undefined,
          conflict ? "unknown" : (turn.execution.recoveredTerminal ?? "unknown"),
        );
        throw new Error(recoveryNotice[conflict ? "unknown" : status]);
      }
      if (active === turn && turn.execution.terminal === undefined)
        emitExecutionObservation(
          readExecutionObserver,
          turn.execution,
          "terminal",
          undefined,
          "unknown",
        );
      throw new Error(error instanceof Error ? error.message.slice(0, 512) : "侧聊请求失败。");
    } finally {
      turn.tools?.closeComputer?.();
      let drain: Promise<void> | undefined;
      if (active === turn) {
        executionHistory.remember(turn.execution);
        if (turn.execution.terminal !== undefined)
          emitExecutionObservation(
            readExecutionObserver,
            turn.execution,
            "terminal",
            turn.execution.durationMs,
            turn.execution.terminal,
          );
        const conflict = turn.execution.terminal === "conflict";
        if (
          !succeeded &&
          turn.conversation &&
          session &&
          (conflict || lostReceipt || session.computerUsed)
        )
          drain = retire(session).catch(() => {});
        clearQuestions(turn);
        if (requestId && threadId && turn.turnId && (conversationId || parentThreadId)) {
          let event: DesktopConversationEvent["event"] | undefined;
          if (conflict) event = { type: "error", message: "", recoveryStatus: "unknown" };
          else if (
            conversationId &&
            turn.terminalEvent &&
            turn.terminalEvent.type === turn.execution.terminal
          )
            event = turn.terminalEvent;
          else if (parentThreadId && !succeeded)
            event = turn.interrupted
              ? { type: "interrupted", threadId, turnId: turn.turnId }
              : {
                  type: "error",
                  message: "",
                  recoveryStatus:
                    turn.execution.recoveredTerminal ??
                    (turn.execution.terminal === "failed" ? "failed" : "unknown"),
                };
          if (event)
            publish?.({
              workspacePath,
              requestId,
              sideChat: true,
              ...(parentThreadId && { sideParent: parentThreadId }),
              event,
            });
        }
        if (!conflict && requestId && threadId && turn.turnId && approvals.size)
          publish?.({
            workspacePath,
            requestId,
            sideChat: true,
            event: { type: "interrupted", threadId, turnId: turn.turnId },
          });
        approvals.clear();
        active = undefined;
      }
      turn.cancel();
      if (drain) await drain;
    }
  }

  function clearQuestions(turn: NonNullable<typeof active>) {
    if (!turn.questions.size) return;
    turn.questions.clear();
    if (threadId && turn.turnId) turn.progress(threadId, turn.turnId, true);
  }

  function reset(): Promise<void> {
    if (closing) return closing;
    const old = session;
    const turn = active;
    const hasPendingQuestions = Boolean(turn?.questions.size);
    session = undefined;
    closing = releaseResources(
      () => {
        if (old && threadId && turn?.requestId && turn.turnId) {
          publish?.({
            workspacePath: old.workspacePath,
            ...(parentThreadId && { sideParent: parentThreadId }),
            requestId: turn.requestId,
            sideChat: true,
            event: { type: "interrupted", threadId, turnId: turn.turnId },
          });
        }
      },
      () => turn?.tools?.closeComputer?.(),
      () => turn && clearQuestions(turn),
      () => turn?.cancel(),
      () => {
        active = undefined;
        approvals.clear();
      },
      () => retiring,
      () => {
        if (!old) return;
        if (hasPendingQuestions && turn?.conversation) {
          // A bound conversation can release pending requests before abort tears down its pipe.
          try {
            return turn.conversation.close();
          } finally {
            old.controller.abort();
          }
        }
        old.controller.abort();
        return old.opening.then(
          (conversation) => conversation.close(),
          () => {},
        );
      },
    ).finally(() => {
      closing = undefined;
    });
    return closing;
  }

  function decide(answer: DecideCommandApproval | DecideFileApproval, kind: "command" | "file") {
    const approval = approvals.get(answer.approvalKey);
    const turn = active;
    if (
      !turn?.conversation ||
      session?.workspacePath !== answer.workspacePath ||
      turn.requestId !== answer.requestId ||
      threadId !== answer.threadId ||
      turn.turnId !== answer.turnId ||
      approval?.itemId !== answer.itemId
    )
      return false;
    if (
      kind === "command" &&
      approval?.type === "commandApprovalRequested" &&
      turn.tools?.decideComputer?.(answer)
    )
      return true;
    const finish = beginApprovalChoice(readExecutionObserver, turn.execution, answer, kind);
    let answered = false;
    try {
      if (kind === "command" && approval?.type === "commandApprovalRequested") {
        turn.conversation.decideCommandApproval(answer);
      } else if (
        kind === "file" &&
        approval?.type === "fileApprovalRequested" &&
        (answer.decision === "accept" || answer.decision === "decline")
      )
        turn.conversation.decideFileApproval({ ...answer, decision: answer.decision });
      else return false;
      answered = true;
    } finally {
      finish?.(answered);
    }
    return true;
  }
  function answerQuestion(answer: AnswerPlanQuestion) {
    const turn = active;
    const question = turn?.questions.get(answer.questionKey);
    if (
      !turn?.conversation ||
      !question ||
      session?.workspacePath !== answer.workspacePath ||
      turn.requestId !== answer.requestId ||
      threadId !== answer.threadId ||
      turn.turnId !== answer.turnId ||
      question.itemId !== answer.itemId
    )
      return false;
    turn.conversation.answerPlanQuestion(answer);
    return true;
  }

  return {
    send,
    readLoadedExecution,
    busy,
    decide,
    answerQuestion,
    attachedId: () => (parentThreadId ? threadId : undefined),
    hasConnection: () => !!session,
    canEvict: () => detached && !busy(),
    detach() {
      detached = true;
      return reset();
    },
    close() {
      closed = true;
      return reset();
    },
  };
}

type SideChatOptions = Pick<
  ConversationOptions,
  "binary" | "onUsage" | "fullAccessAvailable" | "artifactReceipts" | "attachmentDirectory"
> & {
  readEngineOverrides?: () => ConversationOptions["engineOverrides"];
  readExecutionObserver?: ReadExecutionObserver;
  publish?: (message: DesktopConversationEvent) => void;
  onFirstText?: (thread: string, turn: string, ms: number) => void;
  onProgress?: (message: SideChatProgress) => void;
};

export function createSideChat(options: SideChatOptions = {}) {
  const sessions = new Map<string, ReturnType<typeof createSession>>();
  let project: string | undefined;
  let resetting = 0;
  let closed = false;
  function key(path: string, id?: string) {
    return JSON.stringify([path, id ?? null]);
  }
  return {
    async send(
      request: SideChatRequest,
      configure?: (context: SideContext) => SideTools,
      authorizeParent?: (id: string) => void,
    ) {
      if (closed || resetting) throw new Error("侧聊窗口正忙或已关闭。");
      if (project && project !== request.workspacePath) throw new Error("侧聊项目已改变。");
      if (
        request.conversationId !== undefined &&
        !/^[a-zA-Z0-9_-]{1,128}$/.test(request.conversationId)
      )
        throw new Error("侧聊标识无效。");
      const id = key(request.workspacePath, request.conversationId);
      let session = sessions.get(id);
      const firstOpen = !session;
      const parent = request.parentThreadId;
      const restored = request.expectedThreadId ?? undefined;
      let confirmOwner: (() => void) | undefined;
      if (parent !== undefined) {
        if (
          !authorizeParent ||
          !request.conversationId ||
          !request.requestId ||
          request.expectedThreadId === undefined ||
          !isCodexThreadId(parent) ||
          (restored !== undefined && (!isCodexThreadId(restored) || restored === parent))
        )
          throw new Error("侧聊归属无效。");
        confirmOwner = () => authorizeParent(parent);
        if (
          restored &&
          [...sessions.values()].some(
            (other) => other !== session && other.attachedId() === restored && !other.canEvict(),
          )
        )
          throw new Error("此侧聊已在其他标签页打开。");
      } else if (!session && restored !== undefined) throw new Error("侧聊已切换，未发送消息。");
      if (!session) {
        if (sessions.size >= 24) {
          const closedTab = [...sessions].find(([, session]) => session.canEvict());
          if (!closedTab) throw new Error("侧聊数量已达上限，请先关闭或重置侧聊。");
          sessions.delete(closedTab[0]);
        }
        session = createSession(options, parent, restored);
        sessions.set(id, session);
        project = request.workspacePath;
      }
      try {
        return await session.send(request, configure, confirmOwner);
      } catch (error) {
        if (
          parent &&
          firstOpen &&
          !session.hasConnection() &&
          !session.busy() &&
          sessions.get(id) === session
        )
          sessions.delete(id);
        throw error;
      }
    },
    readLoadedExecution(
      path: string,
      conversationId: string | undefined,
      threadId: string,
      turnId: string,
    ) {
      return sessions.get(key(path, conversationId))?.readLoadedExecution(path, threadId, turnId);
    },
    busy: () => [...sessions.values()].some((session) => session.busy()),
    decide: (answer: DecideCommandApproval | DecideFileApproval, kind: "command" | "file") =>
      [...sessions.values()].some((session) => session.decide(answer, kind)),
    answerQuestion: (answer: AnswerPlanQuestion) =>
      !!answer && [...sessions.values()].some((session) => session.answerQuestion(answer)),
    async detach(path: string, id: string) {
      await sessions.get(key(path, id))?.detach();
    },
    async reset(path?: string, id?: string) {
      const all = path === undefined;
      if (all) resetting++;
      const selected = all
        ? [...sessions]
        : [[key(path, id), sessions.get(key(path, id))] as const];
      try {
        await releaseResources(
          ...selected.map(([key, session]) => async () => {
            if (!session) return;
            try {
              await session.close();
            } finally {
              if (sessions.get(key) === session) sessions.delete(key);
            }
          }),
        );
      } finally {
        if (!sessions.size) project = undefined;
        if (all) resetting--;
      }
    },
    close() {
      closed = true;
      return this.reset();
    },
  };
}
