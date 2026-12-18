import { isAbsolute, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DesktopToolError, type ComputerRecipient } from "../../platform/toolContract.ts";
import { createCommandApprovals } from "../../codex/turns/commandApprovals.ts";
import type {
  ComputerApprovalAnswer,
  ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import type { createComputerTaskGrantStore } from "../threads/store/computerTaskGrants.ts";
import {
  assertComputerApprovalAnswer,
  createComputerApprovalGate,
  type ComputerAutoReview,
} from "./computerApprovalGate.ts";
import type { Workspace } from "@shared/workspace/workspace.ts";
import type {
  CommandApprovalEvent,
  DecideCommandApproval,
  DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";
import type { createComputerSessionGrants } from "./computerSessionGrants.ts";
import type { AuthorizeComputerAction } from "../../tools/computer/windowRequest.ts";

const computerTaskDuration = 5 * 60_000;
export type ComputerPermissionPolicy = {
  observeApproval?: (event: CommandApprovalEvent) => void;
  fullAccess?: () => void;
  autoReview?: ComputerAutoReview;
};

export function createComputerTaskController<
  Submission extends {
    workspace: Workspace;
    requestId?: string;
    observeOnly?: boolean;
  },
>({
  grants,
  sessionGrants,
  foregroundSignal,
  ownsSubmission,
  ownedThreadId,
  engineCwd,
  publish,
}: {
  grants?: ReturnType<typeof createComputerTaskGrantStore>;
  sessionGrants?: ReturnType<typeof createComputerSessionGrants>;
  foregroundSignal: () => AbortSignal;
  ownsSubmission: (submission: Submission) => boolean;
  ownedThreadId: (workspace: Workspace) => string | null;
  engineCwd: (workspace: Workspace) => string;
  publish?: (message: DesktopConversationEvent) => void;
}) {
  let activeOperation: Promise<void> | undefined;
  let computerStop: AbortController | undefined;
  let computerApproval:
    | {
        threadId: string;
        turnId: string;
        signal: AbortSignal;
        submission: Submission;
        itemId: string;
        approvals: ReturnType<typeof createCommandApprovals>;
        request: ComputerApprovalRequest;
      }
    | undefined;
  async function runComputerOperation(
    submission: Submission,
    turnId: string,
    turnSignal: AbortSignal,
    recipient: ComputerRecipient | undefined,
    execute: (authorize: AuthorizeComputerAction, signal: AbortSignal) => Promise<void>,
    recipientSignal?: AbortSignal,
    policy?: ComputerPermissionPolicy,
  ) {
    const lifetime = new AbortController();
    computerStop = lifetime;
    const expiresAt = Date.now() + computerTaskDuration;
    const signal = AbortSignal.any([
      foregroundSignal(),
      lifetime.signal,
      AbortSignal.timeout(computerTaskDuration),
      turnSignal,
      ...(recipientSignal ? [recipientSignal] : []),
    ]);
    const workspace = submission.workspace;
    const gate = createComputerApprovalGate({
      grants,
      sessionGrants,
      turnId,
      recipient,
      recipientSignal,
      observeOnly: submission.observeOnly,
      fullAccess: policy?.fullAccess,
      expiresAt,
      onRevoke: () => lifetime.abort(new DOMException("电脑任务授权已撤销。", "AbortError")),
    });

    function assertOwner(stop: AbortSignal, threadId: string) {
      stop.throwIfAborted();
      if (!ownsSubmission(submission) || ownedThreadId(workspace) !== threadId)
        throw new Error("电脑任务所属的聊天已切换。");
      if (Date.now() >= expiresAt) throw new DOMException("电脑操控已超时。", "AbortError");
    }

    try {
      const threadId = ownedThreadId(workspace);
      if (!threadId) throw new Error("电脑任务所属的聊天已切换。");
      assertOwner(signal, threadId);
      const authorize: AuthorizeComputerAction = async (details, actionLifetime) => {
        const stop = actionLifetime ? AbortSignal.any([actionLifetime, signal]) : signal;
        assertOwner(stop, threadId);
        const cwd = engineCwd(workspace);
        const requestId = submission.requestId;
        return gate.authorize(details, {
          workspacePath: cwd,
          sessionWorkspacePath: workspace.path,
          threadId,
          checkOwner: () => assertOwner(stop, threadId),
          automatic: policy?.autoReview && { setting: policy.autoReview, signal: stop },
          ask: async (approval) => {
            assertOwner(stop, threadId);
            if (!requestId || !publish || computerApproval || !isAbsolute(cwd))
              throw new DesktopToolError("computer_authorization_expired");
            // Only normalize the host-owned path. Shell commands still require an exact cwd.
            const approvals = createCommandApprovals(resolve(cwd), undefined, (event) => {
              policy?.observeApproval?.(event);
              publish({ workspacePath: workspace.path, requestId, event });
            });
            const itemId = "computer-" + randomUUID();
            computerApproval = {
              threadId,
              turnId,
              itemId,
              signal: stop,
              submission,
              approvals,
              request: approval,
            };
            approvals.bind(turnId);
            const decision = Promise.withResolvers<
              ComputerApprovalAnswer | "decline" | "expired"
            >();
            const abort = () => decision.resolve("expired");
            stop.addEventListener("abort", abort, { once: true });
            try {
              approvals.request(
                { params: { threadId, turnId, itemId } },
                (_decision, explicitDecline) =>
                  decision.resolve(explicitDecline ? "decline" : "expired"),
                stop,
                threadId,
                {
                  command: details.command,
                  reason: details.reason,
                  computerApproval: { request: approval, accept: decision.resolve },
                },
              );
              const choice = await decision.promise;
              assertOwner(stop, threadId);
              if (choice === "decline") throw new DesktopToolError("declined");
              if (choice === "expired")
                throw new DesktopToolError("computer_authorization_expired");
              return choice;
            } finally {
              stop.removeEventListener("abort", abort);
              approvals.close();
              computerApproval = undefined;
            }
          },
        });
      };
      await execute(authorize, signal);
      assertOwner(signal, threadId);
    } finally {
      computerStop = undefined;
      gate.dispose();
      lifetime.abort();
    }
  }

  return {
    async runDirect(
      submission: Submission,
      turnId: string,
      signal: AbortSignal,
      recipient: ComputerRecipient | undefined,
      execute: (authorize: AuthorizeComputerAction, signal: AbortSignal) => Promise<void>,
      recipientSignal?: AbortSignal,
      policy?: ComputerPermissionPolicy,
    ) {
      if (computerStop) throw new DesktopToolError("busy");
      const work = runComputerOperation(
        submission,
        turnId,
        signal,
        recipient,
        execute,
        recipientSignal,
        policy,
      );
      activeOperation = work.then(
        () => {},
        () => {},
      );
      try {
        await work;
      } finally {
        activeOperation = undefined;
      }
    },
    decide(submission: Submission | undefined, answer: DecideCommandApproval) {
      if (computerApproval) {
        if (
          !submission ||
          computerApproval.signal.aborted ||
          !ownsSubmission(submission) ||
          computerApproval.submission !== submission ||
          submission.workspace.path !== answer.workspacePath ||
          submission.requestId !== answer.requestId ||
          ownedThreadId(submission.workspace) !== answer.threadId
        )
          throw new Error("这项命令审批已失效。");
        if (answer.itemId !== computerApproval.itemId) return false;
        if (answer.decision === "accept")
          assertComputerApprovalAnswer(computerApproval.request, answer.computerApproval);
        computerApproval.approvals.decide(answer);
        return true;
      }
      return false;
    },
    approvalOwner(submission: Submission | undefined) {
      return computerApproval &&
        !computerApproval.signal.aborted &&
        submission === computerApproval.submission &&
        ownsSubmission(submission)
        ? {
            workspacePath: submission.workspace.path,
            projectless: submission.workspace.kind === "projectless",
            requestId: submission.requestId,
            threadId: computerApproval.threadId,
            turnId: computerApproval.turnId,
            detachable: false,
          }
        : undefined;
    },
    cancel(active: Submission | undefined, target: { workspacePath: string; requestId: string }) {
      if (
        !computerStop ||
        !active ||
        active.workspace.path !== target?.workspacePath ||
        active.requestId !== target.requestId
      )
        return { requested: false };
      computerStop.abort();
      return { requested: true };
    },
    pending: () => activeOperation,
  };
}
