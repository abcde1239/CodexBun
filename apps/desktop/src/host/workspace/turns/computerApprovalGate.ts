import {
  DesktopToolError,
  type ComputerRecipient,
  type ReviewComputerAction,
} from "../../platform/toolContract.ts";
import {
  isComputerApprovalRequest,
  matchesComputerApproval,
  type ComputerApprovalAnswer,
  type ComputerApprovalCapability,
  type ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";
import {
  computerGrantText,
  type ComputerCapabilityKey,
  type createComputerTaskGrantStore,
} from "../threads/store/computerTaskGrants.ts";
import type { ComputerTaskGrant } from "@shared/computer/computerUse.ts";
import type { createComputerSessionGrants } from "./computerSessionGrants.ts";
import type {
  ComputerActionGuard,
  ComputerActionRequest,
} from "../../tools/computer/windowRequest.ts";

const observations = new Set<ComputerApprovalCapability>([
  "read",
  "discover-apps",
  "discover-titles",
  "screenshot",
]);
type SessionCapability = Extract<
  ComputerTaskGrant,
  { kind: "capability"; scope: "session" }
>["capability"];

const reusableDiscoveryCapabilities = new Set<ComputerApprovalCapability>([
  "discover-apps",
  "discover-titles",
]);
const reusableTargetSessionCapabilities = new Set<ComputerApprovalCapability>([
  "read",
  "screenshot",
]);
const reusableTurnCapabilities = new Set<ComputerApprovalCapability>([
  "read",
  "screenshot",
  "navigate",
]);

export function assertComputerApprovalAnswer(request: ComputerApprovalRequest, answer: unknown) {
  if (!matchesComputerApproval(request, answer)) throw new Error("这项电脑审批的范围无效。");
}

export type ComputerAutoReviewState = { stopped?: true; unavailable?: true };
export type ComputerAutoReview = {
  model: string;
  channel?: "desktop" | "mobile";
  binding?: () => Promise<string | undefined>;
  state?: ComputerAutoReviewState;
  confirm: (recipientLabel: string, signal: AbortSignal) => Promise<boolean>;
  review: ReviewComputerAction;
};

export function createComputerApprovalGate({
  grants,
  sessionGrants,
  expiresAt,
  turnId,
  recipient,
  recipientSignal,
  observeOnly,
  fullAccess,
  onRevoke,
}: {
  grants?: ReturnType<typeof createComputerTaskGrantStore>;
  sessionGrants?: ReturnType<typeof createComputerSessionGrants>;
  expiresAt: number;
  turnId: string;
  recipient?: ComputerRecipient;
  recipientSignal?: AbortSignal;
  observeOnly?: boolean;
  fullAccess?: () => void;
  onRevoke: () => void;
}) {
  const usedGrants = new Set<string>();
  const usedSessionGrants = new Set<string>();
  const unsubscribe = grants?.subscribe((id) => {
    if (usedGrants.has(id)) onRevoke();
  });
  const unsubscribeSession = sessionGrants?.subscribe((id) => {
    if (usedSessionGrants.has(id)) onRevoke();
  });
  let authorizing = false;

  async function authorize(
    details: ComputerActionRequest,
    {
      workspacePath,
      sessionWorkspacePath = workspacePath,
      threadId,
      checkOwner,
      ask,
      automatic,
    }: {
      workspacePath: string;
      sessionWorkspacePath?: string;
      threadId: string;
      checkOwner: () => void;
      ask: (request: ComputerApprovalRequest) => Promise<ComputerApprovalAnswer>;
      automatic?: { signal: AbortSignal; setting: ComputerAutoReview };
    },
  ): Promise<ComputerActionGuard> {
    checkOwner();
    if (authorizing) throw new Error("电脑任务审批已失效。");
    authorizing = true;
    try {
      return await resolve();
    } finally {
      authorizing = false;
    }

    async function resolve() {
      const target = details.computerTarget;
      const proposal = details.approval;
      if (!isComputerApprovalRequest(proposal)) throw new DesktopToolError("not_allowed");
      const sharesObservation = proposal.capabilities.some((kind) => observations.has(kind));
      if (
        sharesObservation &&
        (!recipient ||
          !computerGrantText(recipient.id, 1024) ||
          !computerGrantText(recipient.label, 512))
      )
        throw new Error("无法确认电脑观测的模型接收方。");
      if (observeOnly && !proposal.capabilities.every((kind) => observations.has(kind)))
        throw new DesktopToolError("not_allowed");
      if (fullAccess) {
        fullAccess();
        await details.revalidate?.();
        return guard();
      }

      if (automatic) {
        if (
          !sessionGrants ||
          !recipientSignal ||
          recipientSignal.aborted ||
          !recipient ||
          !computerGrantText(recipient.id, 1024) ||
          !computerGrantText(recipient.sessionId, 1024) ||
          !computerGrantText(recipient.label, 512)
        )
          throw new DesktopToolError("not_allowed");
        const { signal, setting } = automatic;
        if (!computerGrantText(setting.model, 256)) throw new DesktopToolError("not_allowed");
        if (setting.state?.stopped) throw new DesktopToolError("computer_authorization_expired");
        const binding = setting.channel === "mobile" ? await setting.binding?.() : undefined;
        checkOwner();
        if (setting.channel === "mobile" && !binding)
          throw new DesktopToolError("computer_authorization_expired");
        const checkBinding = async () => {
          if (binding && (await setting.binding?.()) !== binding)
            throw new DesktopToolError("computer_authorization_expired");
          checkOwner();
        };
        const key = JSON.stringify([
          "review-delegation",
          sessionWorkspacePath,
          threadId,
          recipient.id,
          recipient.sessionId,
          setting.model,
          setting.channel ?? "desktop",
          binding,
        ]);
        let delegation = sessionGrants.find(key, recipientSignal);
        if (!delegation) {
          const confirmed = await setting.confirm(recipient.label, signal);
          if (confirmed && binding) await checkBinding();
          else checkOwner();
          if (!confirmed) {
            if (setting.state) setting.state.stopped = true;
            throw new DesktopToolError("declined");
          }
          delegation = sessionGrants.delegateReview(
            key,
            {
              workspacePath: sessionWorkspacePath,
              threadId,
              label: setting.channel === "mobile" ? "手机 · 审核委托" : "审核委托",
              recipientLabel: setting.model,
            },
            recipientSignal,
            setting.channel === "mobile" ? true : undefined,
          );
        }
        const checkReview = guard(undefined, [delegation]);
        await details.revalidate?.();
        checkReview();
        let decision: Awaited<ReturnType<ReviewComputerAction>> = "unavailable";
        try {
          if (!setting.state?.unavailable)
            decision = await setting.review(
              {
                target: proposal.target,
                capabilities: proposal.capabilities,
                command: details.command,
              },
              signal,
            );
        } catch {
          // A transport or reviewer failure is never an approval.
        }
        checkReview();
        if (decision === "deny") {
          if (setting.state) setting.state.stopped = true;
          throw new DesktopToolError("declined");
        }
        if (decision !== "allow") {
          if (decision === "unavailable" && setting.state) setting.state.unavailable = true;
          await details.revalidate?.();
          checkReview();
          const approval: ComputerApprovalRequest = {
            ...proposal,
            purpose: proposal.purpose ?? "自动审核未能确认此操作，请决定是否只允许本次执行。",
            ...(sharesObservation && { recipient: recipient.label }),
            scopes: ["once"],
            expiresAt,
          };
          try {
            assertComputerApprovalAnswer(approval, await ask(approval));
          } catch (error) {
            if (setting.state && error instanceof DesktopToolError && error.code === "declined")
              setting.state.stopped = true;
            throw error;
          }
        }
        await details.revalidate?.();
        if (binding) await checkBinding();
        checkReview();
        return checkReview;
      }

      const kind = proposal.capabilities[0];
      // Remember only capabilities that the adapter can bind to a verified
      // application/profile and a repeatably checked current context.
      const remembered: ComputerCapabilityKey | undefined =
        !details.oneShot &&
        proposal.scopes.includes("chat") &&
        proposal.capabilities.length === 1 &&
        target &&
        computerGrantText(target.stableId, 1024) &&
        computerGrantText(target.contextId, 1024) &&
        ((kind === "read" && recipient?.reusable === true) ||
          kind === "navigate" ||
          kind === "page")
          ? {
              stableTargetId: target.stableId,
              contextId: target.contextId,
              capability: kind,
              ...(kind === "read" && { recipientId: recipient!.id }),
            }
          : undefined;
      const turnGrants = !details.oneShot ? details.turnGrants : undefined;
      const turnKeys =
        turnGrants &&
        details.taskKey &&
        target &&
        computerGrantText(target.id, 1024) &&
        computerGrantText(target.contextId, 1024) &&
        recipient &&
        computerGrantText(recipient.id, 1024) &&
        proposal.scopes.includes("task")
          ? proposal.capabilities
              .filter((capability) => reusableTurnCapabilities.has(capability))
              .map((capability) => ({
                capability,
                key: JSON.stringify([
                  workspacePath,
                  threadId,
                  turnId,
                  details.taskKey,
                  target.id,
                  target.stableId,
                  target.contextId,
                  recipient.id,
                  capability,
                ]),
              }))
          : undefined;

      const binding = details.sessionBinding;
      const sessionKeys = new Map<
        ComputerApprovalCapability,
        { capability: SessionCapability; key: string }
      >();
      if (
        sessionGrants &&
        !details.oneShot &&
        proposal.scopes.includes("session") &&
        recipientSignal &&
        !recipientSignal.aborted &&
        binding &&
        computerGrantText(binding.scope, 4096) &&
        recipient &&
        computerGrantText(recipient.id, 1024) &&
        computerGrantText(recipient.sessionId, 1024) &&
        computerGrantText(recipient.label, 512)
      ) {
        const permitted =
          binding.kind === "discovery"
            ? reusableDiscoveryCapabilities
            : binding.kind === "target" &&
                details.revalidate &&
                target &&
                computerGrantText(target.id, 1024) &&
                computerGrantText(target.contextId, 1024)
              ? reusableTargetSessionCapabilities
              : undefined;
        for (const capability of proposal.capabilities) {
          if (!permitted?.has(capability)) continue;
          sessionKeys.set(capability, {
            capability: capability as SessionCapability,
            key: JSON.stringify([
              sessionWorkspacePath,
              threadId,
              recipient.id,
              recipient.sessionId,
              binding.kind,
              binding.scope,
              binding.kind === "target" ? [target!.id, target!.stableId, target!.contextId] : null,
              capability,
            ]),
          });
        }
      }

      await details.revalidate?.();
      checkOwner();
      const existing = remembered && grants?.findCapability(workspacePath, threadId, remembered);
      if (existing) return guard(existing);

      const reusedSessionIds: string[] = [];
      const missing = proposal.capabilities.filter((capability) => {
        const session = sessionKeys.get(capability);
        const id = session && recipientSignal && sessionGrants?.find(session.key, recipientSignal);
        if (id) {
          reusedSessionIds.push(id);
          usedSessionGrants.add(id);
          return false;
        }
        const turn = turnKeys?.find((key) => key.capability === capability);
        return !turn || !turnGrants?.has(turn.key);
      });
      const checkReuse = guard(undefined, reusedSessionIds);
      if (!missing.length) return checkReuse;

      const approval: ComputerApprovalRequest = {
        ...proposal,
        ...(sharesObservation && { recipient: recipient!.label }),
        capabilities: missing,
        scopes: proposal.scopes.filter((scope) => {
          if (scope === "chat") return !!grants && !!remembered;
          if (scope === "task")
            return missing.every((capability) =>
              turnKeys?.some((item) => item.capability === capability),
            );
          if (scope === "session")
            return missing.every((capability) => sessionKeys.has(capability));
          return true;
        }),
        expiresAt,
      };
      const answer = await ask(approval);
      await details.revalidate?.();
      checkReuse();
      assertComputerApprovalAnswer(approval, answer);
      if (answer.scope === "chat") {
        if (!grants || !remembered || !target)
          throw new DesktopToolError("computer_authorization_expired");
        return guard(
          grants.rememberCapability({
            ...remembered,
            scope: "chat",
            ...(kind === "read" && { recipientLabel: recipient!.label }),
            workspacePath,
            threadId,
            label: target.label,
          }),
          reusedSessionIds,
        );
      }
      if (answer.scope === "task" && turnKeys && turnGrants) {
        for (const { key, capability } of turnKeys) {
          if (missing.includes(capability)) turnGrants.add(key);
        }
      }
      if (answer.scope === "session") {
        if (!sessionGrants || !recipient || !recipientSignal)
          throw new DesktopToolError("computer_authorization_expired");
        for (const capability of missing) {
          const entry = sessionKeys.get(capability);
          if (!entry) throw new DesktopToolError("computer_authorization_expired");
          reusedSessionIds.push(
            sessionGrants.remember(
              entry.key,
              {
                capability: entry.capability,
                workspacePath: sessionWorkspacePath,
                threadId,
                label: proposal.target,
                recipientLabel: recipient.label,
              },
              recipientSignal,
            ),
          );
        }
      }
      return guard(undefined, reusedSessionIds);
    }

    function guard(grantId?: string, sessionIds: readonly string[] = []) {
      if (grantId) usedGrants.add(grantId);
      for (const id of sessionIds) usedSessionGrants.add(id);
      const check: ComputerActionGuard = () => {
        checkOwner();
        fullAccess?.();
        if ((grantId && !grants?.has(grantId)) || sessionIds.some((id) => !sessionGrants?.has(id)))
          throw new DOMException("电脑任务授权已撤销。", "AbortError");
      };
      check();
      return check;
    }
  }

  return {
    authorize,
    dispose() {
      unsubscribe?.();
      unsubscribeSession?.();
    },
  };
}
