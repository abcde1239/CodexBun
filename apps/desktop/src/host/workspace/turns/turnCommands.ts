import {
  beginApprovalChoice,
  takeMobileExecutionTrace,
} from "../../orchestration/execution/observation.ts";
import type { WorkspaceRuntime } from "../lanes/runtime.ts";
import { submissionAttachmentDisplay } from "./mainChatSubmission.ts";
import type { createMainChatExecution } from "./mainChatExecution.ts";
import { computerInstruction } from "../../tools/computer/windowRequest.ts";
import { isAgentsConcurrencyLimit } from "@shared/settings/agentsConcurrency.ts";
import { isCodexThreadId } from "@shared/conversation/codexThreadId.ts";
import { validateFileAttachments } from "@shared/composer/attachmentInput.ts";
import { validateImageInputs } from "@shared/composer/imageInput.ts";
import {
  invalidComposerResources,
  parseComposerResourceHandles,
  rejectComposerResourceHandles,
  unsupportedComposerResources,
} from "../../codex/resources/composerResources.ts";
import { validQueueId } from "./messageQueue.ts";
import type {
  AnswerPlanQuestion,
  CancelQueuedMessage,
  DecideFileApproval,
  DecideCommandApproval,
  EditQueuedMessage,
  InterruptTurn,
  QueueMessage,
  SteerTurn,
  SubmitMessage,
} from "@shared/conversation/conversation.ts";
import { resolveSendPolicy } from "../../codex/turns/permissionAdapter.ts";
import { rejectArchivedRoute } from "../threads/threadCatalog.ts";
function checkOffsets(text: string, resourceHandles: string[], resourceOffsets?: number[]) {
  if (
    resourceOffsets !== undefined &&
    (!Array.isArray(resourceOffsets) ||
      resourceOffsets.length !== resourceHandles.length ||
      typeof text !== "string" ||
      !Array.from(resourceOffsets).every(
        (offset) =>
          Number.isInteger(offset) &&
          offset >= 0 &&
          offset <= text.length &&
          !(
            offset > 0 &&
            /[\uD800-\uDBFF]/.test(text.charAt(offset - 1)) &&
            /[\uDC00-\uDFFF]/.test(text.charAt(offset))
          ),
      ))
  )
    throw invalidComposerResources();
}
export function createTurnCommands(
  {
    state,
    options: runtimeOptions,
    computerTasks,
    activeSession,
    publish,
    ownedThreadId,
    boundTurn,
    boundInputTurn,
    verifySendScope,
    requestIds,
    queue,
    selectedTarget,
    recoveryProject,
    requireLiveScratch,
    assertReviewEnabled,
    store,
    assertProjectRoot,
    engineCwd,
    composerHandles,
    computerWindowAvailable,
    sideChat,
  }: WorkspaceRuntime,
  { start }: ReturnType<typeof createMainChatExecution>,
) {
  function decideApproval(answer: DecideCommandApproval, kind: "file" | "command") {
    if (sideChat.decide(answer, kind)) return { answered: true } as const;
    const submission = state.active;
    if (kind === "command" && computerTasks.decide(submission, answer))
      return { answered: true } as const;
    const owner = activeSession(answer);
    if (
      !publish ||
      !submission ||
      !owner ||
      owner.threadId !== answer.threadId ||
      ownedThreadId(submission.workspace) !== owner.threadId
    )
      throw new Error(
        kind === "command" ? "这项命令审批已失效。" : "This file approval is no longer active",
      );
    const finish = beginApprovalChoice(
      runtimeOptions.readExecutionObserver,
      submission,
      answer,
      kind,
    );
    let answered = false;
    try {
      if (kind === "command") owner.decideCommandApproval(answer);
      else if (answer.decision === "accept" || answer.decision === "decline")
        owner.decideFileApproval({ ...answer, decision: answer.decision });
      else throw new Error("文件审批仅允许单次授权。");
      answered = true;
    } finally {
      finish?.(answered);
    }
    return { answered: true } as const;
  }
  return {
    async sendMessage(this: void, text: string) {
      await start({ text });
    },

    cancelComputerTask(this: void, target: { workspacePath: string; requestId: string }) {
      return computerTasks.cancel(state.active, target);
    },

    async interruptTurn(this: void, target: InterruptTurn) {
      const owner = activeSession(target);
      if (!owner) throw new Error("This turn is no longer active");
      if (state.active?.turnId === target.turnId && owner.threadId === target.threadId)
        state.active.computerTurn?.close();
      await owner.interruptTurn({ threadId: target.threadId, turnId: target.turnId });
      return { requested: true } as const;
    },

    async steerTurn(this: void, target: SteerTurn, mobileControlId?: string) {
      rejectComposerResourceHandles(target);
      const { owner } = boundInputTurn(target);
      const attachments = validateFileAttachments(target.attachments);
      const images = target.images === undefined ? undefined : validateImageInputs(target.images);
      const result = await owner.steerTurn({
        threadId: target.threadId,
        turnId: target.turnId,
        text: target.text,
        images,
        ...(attachments.length && { attachments }),
      });
      if (mobileControlId)
        publish?.({
          workspacePath: target.workspacePath,
          requestId: target.requestId,
          event: {
            type: "mobileSteer",
            threadId: target.threadId,
            turnId: target.turnId,
            id: mobileControlId,
            text: target.text,
            ...submissionAttachmentDisplay(images ?? [], attachments),
            ...(result.fileAttachments && { fileAttachments: result.fileAttachments }),
          },
        });
      return result;
    },

    queueMessage(this: void, input: QueueMessage) {
      const { submission } = boundInputTurn(input);
      const handles = parseComposerResourceHandles(input.resourceHandles);
      checkOffsets(input.text, handles, input.resourceOffsets);
      if (handles.length) {
        if (!store || input.computerUse !== undefined || input.options?.review || submission.origin)
          throw unsupportedComposerResources();
        assertProjectRoot(engineCwd(submission.workspace));
        composerHandles.resolve(submission.workspace.path, handles);
      }
      if (input.options?.collaborationMode !== undefined)
        throw new Error("排队消息不能选择计划模式。");
      const { queuedRequestId: id, requestId } = input;
      if (!publish || !validQueueId(id) || id === requestId) throw new Error("排队消息标识无效。");
      const permissionMode = resolveSendPolicy(input.permissionMode);
      // boundInputTurn just checked ownership. Keep a separate guard when a
      // non-read-only policy must perform additional permission or root checks.
      if (permissionMode !== "read-only")
        verifySendScope(submission.workspace, permissionMode, input.threadId);
      if (input.computerUse !== undefined) {
        if (input.computerUse !== true || !store || submission.origin || !computerWindowAvailable())
          throw new Error("当前不能排队发送电脑任务。");
        computerInstruction(input.text);
      }
      requestIds.issue(
        id,
        () =>
          queue.enqueue(submission.workspace, {
            ...input,
            permissionMode,
            resourceHandles: handles,
          }),
        "排队消息标识无效。",
      );
      return { queuedRequestId: id };
    },

    cancelQueuedMessage(this: void, target: CancelQueuedMessage) {
      const workspace = selectedTarget(target?.workspacePath);
      return queue.cancel(workspace, ownedThreadId(workspace), target);
    },

    editQueuedMessage(this: void, target: EditQueuedMessage) {
      const workspace = selectedTarget(target?.workspacePath);
      return queue.edit(workspace, ownedThreadId(workspace), target);
    },

    listRecoveredQueue(
      this: void,
      { workspacePath, threadId }: { workspacePath: string; threadId: string },
    ) {
      return queue.listRecovered(recoveryProject(workspacePath, threadId), threadId);
    },

    removeRecoveredQueue(
      this: void,
      { workspacePath, threadId, id }: { workspacePath: string; threadId: string; id: string },
    ) {
      return queue.removeRecovered(recoveryProject(workspacePath, threadId), threadId, id);
    },

    answerPlanQuestion(this: void, answer: AnswerPlanQuestion) {
      if (sideChat.answerQuestion(answer)) return { answered: true } as const;
      const { owner } = boundTurn(answer);
      if (!publish) throw new Error("问题已失效。");
      owner.answerPlanQuestion(answer);
      return { answered: true } as const;
    },

    decideFileApproval: (answer: DecideFileApproval) => decideApproval(answer, "file"),

    decideCommandApproval: (answer: DecideCommandApproval) => decideApproval(answer, "command"),

    submitMessage(
      this: void,
      input: SubmitMessage,
      origin?: "mobile",
      commit?: () => Promise<void>,
    ) {
      const {
        requestId,
        workspacePath,
        text,
        images,
        attachments: untrustedAttachments,
        options,
        permissionMode,
        expectedThreadId,
        agentsConcurrencyLimit,
        continueFromTurnId,
        recoveredQueueId,
        resourceHandles: untrustedHandles,
        resourceOffsets,
        editFrom,
        computerUse,
      } = input;
      const onExecutionTrace = origin === "mobile" ? takeMobileExecutionTrace(input) : undefined;
      if (typeof requestId !== "string" || !requestId.trim()) throw new Error("Missing request ID");
      const owner = selectedTarget(workspacePath);
      const attachments = validateFileAttachments(untrustedAttachments);
      requireLiveScratch(owner);
      if (options?.review && owner.kind !== "projectless") assertReviewEnabled(owner.path);
      const policy = resolveSendPolicy(
        permissionMode === undefined && owner.kind === "projectless"
          ? "request-approval"
          : permissionMode,
      );
      if (
        options?.review &&
        (policy !== "read-only" ||
          owner.kind === "projectless" ||
          options.collaborationMode ||
          (!computerUse && (images?.length || attachments.length)) ||
          untrustedHandles?.length ||
          editFrom ||
          continueFromTurnId ||
          recoveredQueueId)
      )
        throw new Error("代码审查需要项目中的只读新消息，不能附带文件、图片或资源。");
      const resourceHandles = parseComposerResourceHandles(untrustedHandles);
      checkOffsets(text, resourceHandles, resourceOffsets);
      if (resourceHandles.length) {
        if (
          !store ||
          continueFromTurnId !== undefined ||
          recoveredQueueId !== undefined ||
          options?.collaborationMode !== undefined
        )
          throw unsupportedComposerResources();
        if (expectedThreadId === undefined)
          throw new Error("发送资源引用需要明确当前会话，未发送消息。");
        assertProjectRoot(engineCwd(owner));
        if (owner.kind !== "projectless") store.projectThreads(owner.path);
        composerHandles.resolve(owner.path, resourceHandles);
      }
      if (
        options?.collaborationMode !== undefined &&
        (options.collaborationMode !== "plan" ||
          owner.kind === "projectless" ||
          continueFromTurnId !== undefined ||
          recoveredQueueId !== undefined)
      )
        throw new Error("只有已登记项目中的新消息可以选择计划模式。");
      verifySendScope(owner, policy, expectedThreadId);
      let selectedComputerInstruction: string | undefined;
      if (computerUse !== undefined) {
        if (
          computerUse !== true ||
          (origin !== undefined && (origin !== "mobile" || !expectedThreadId)) ||
          !store ||
          !publish ||
          resourceHandles.length ||
          editFrom !== undefined ||
          continueFromTurnId !== undefined ||
          recoveredQueueId !== undefined ||
          !computerWindowAvailable(origin)
        )
          throw new Error(
            "@Computer 需要在已启用电脑操控的 Windows 主机上使用，请检查电脑操控设置和消息类型。",
          );
        if (owner.kind !== "projectless")
          rejectArchivedRoute(store.projectThreads(owner.path), expectedThreadId ?? null);
        selectedComputerInstruction = computerInstruction(text);
      }
      if (editFrom !== undefined) {
        if (
          !store ||
          owner.kind === "projectless" ||
          !isCodexThreadId(expectedThreadId) ||
          continueFromTurnId !== undefined ||
          recoveredQueueId !== undefined ||
          agentsConcurrencyLimit !== undefined
        )
          throw new Error("编辑重发需要明确选中已保存的项目会话。");
        if (
          !editFrom ||
          typeof editFrom.turnId !== "string" ||
          !editFrom.turnId.trim() ||
          typeof editFrom.expectedLastTurnId !== "string" ||
          !editFrom.expectedLastTurnId.trim() ||
          typeof editFrom.originalText !== "string" ||
          !editFrom.originalText.trim() ||
          (text === editFrom.originalText && !resourceHandles.length)
        )
          throw new Error("编辑重发需要有效的原回合、最新回合和已修改的文本。");
        if (images?.length || attachments.length || options?.collaborationMode !== undefined)
          throw new Error("编辑重发不支持附件或计划模式。");
      }
      if (continueFromTurnId !== undefined && !expectedThreadId)
        throw new Error("继续请求需要明确当前会话。");
      if (agentsConcurrencyLimit !== undefined) {
        if (!isAgentsConcurrencyLimit(agentsConcurrencyLimit))
          throw new Error("无效的子代理并发上限。");
        if (
          !store ||
          owner.kind === "projectless" ||
          expectedThreadId !== null ||
          continueFromTurnId !== undefined ||
          recoveredQueueId !== undefined
        )
          throw new Error("子代理并发上限仅适用于已登记项目的新主聊天。");
      }
      if (recoveredQueueId !== undefined && (!expectedThreadId || continueFromTurnId !== undefined))
        throw new Error("请在原会话中手动发送暂停消息。");
      void requestIds.issue(
        requestId,
        () =>
          start({
            text,
            requestId,
            images,
            attachments,
            options,
            mode: policy,
            submittedScope: { expectedThreadId, permissionMode },
            continueFromTurnId,
            recoveredQueueId,
            agentsConcurrencyLimit,
            resourceHandles,
            editFrom,
            origin,
            commit,
            resourceOffsets: resourceOffsets?.slice(),
            selectedComputerInstruction,
            onExecutionTrace,
          }),
        continueFromTurnId !== undefined ? "继续请求需要新的请求标识。" : undefined,
      );
      return { requestId };
    },
  };
}
