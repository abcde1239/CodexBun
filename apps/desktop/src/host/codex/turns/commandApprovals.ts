import { beginComputerApprovalTiming } from "./computerTimings.ts";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, normalize, relative, sep } from "node:path";
import type { CommandApprovalDecision, Packet } from "../client/appServer.ts";
import { randomUUID } from "node:crypto";
import type {
  CommandApprovalEvent,
  DecideCommandApproval,
  FileApprovalRef,
} from "@shared/conversation/conversation.ts";

import {
  isComputerApprovalRequest,
  matchesComputerApproval,
  type ComputerApprovalAnswer,
  type ComputerApprovalRequest,
  type ComputerApprovalReceipt,
} from "@codexbun/mobile-protocol/computerApproval";

const fields = new Set([
  "threadId",
  "turnId",
  "itemId",
  "startedAtMs",
  "kind",
  "command",
  "cwd",
  "reason",
  "approvalId",
  "environmentId",
  "commandActions", // Derived display hints. The complete command string is shown.
  "additionalPermissions",
  "networkApprovalContext",
  "proposedExecpolicyAmendment",
  "proposedNetworkPolicyAmendments",
  "availableDecisions",
]);

export type CommandApprovalPrompt = {
  command: string;
  cwd: string;
  reason: string | null;
  threadId: string;
  hasRuleSuggestion: boolean;
};
type Decision = CommandApprovalDecision;
type Choice = Decision | { computerApproval: ComputerApprovalAnswer };
type ScopedComputerApproval = {
  request: ComputerApprovalRequest;
  accept: (answer: ComputerApprovalAnswer) => void;
};
type Prompt = CommandApprovalPrompt;
type Confirm = (prompt: Prompt, signal: AbortSignal) => Promise<boolean>;

const visible = (value: unknown, limit: number): value is string =>
  typeof value === "string" &&
  value.length <= limit &&
  !!value.trim() &&
  !/[^\u0020-\u007e\p{L}\p{N}\p{M}\p{P}\p{S}]/u.test(value) &&
  !/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(value);

function readPrompt(params: NonNullable<Packet["params"]>, threadId: string): Prompt | undefined {
  const raw = params as Record<string, unknown>;
  const { command, cwd, reason, kind, availableDecisions, proposedExecpolicyAmendment } = raw;
  if (
    Object.keys(raw).some((key) => !fields.has(key)) ||
    (kind !== undefined && kind !== "command") ||
    (raw.environmentId != null && raw.environmentId !== "local") ||
    (proposedExecpolicyAmendment != null &&
      (!Array.isArray(proposedExecpolicyAmendment) ||
        !proposedExecpolicyAmendment.length ||
        !proposedExecpolicyAmendment.every((arg) => typeof arg === "string"))) ||
    [
      "approvalId",
      "additionalPermissions",
      "networkApprovalContext",
      "proposedNetworkPolicyAmendments",
    ].some((key) => raw[key] != null) ||
    (availableDecisions != null &&
      (!Array.isArray(availableDecisions) ||
        !availableDecisions.includes("accept") ||
        !(availableDecisions.includes("decline") || availableDecisions.includes("cancel")))) ||
    !visible(command, 480) ||
    !visible(cwd, 240) ||
    !isAbsolute(cwd) ||
    (reason != null && !visible(reason, 240))
  )
    return;
  return {
    command,
    cwd,
    reason: reason ?? null,
    threadId,
    hasRuleSuggestion: proposedExecpolicyAmendment != null,
  };
}

function offeredPrefix(params: NonNullable<Packet["params"]>): string[] | undefined {
  const { proposedExecpolicyAmendment: prefix, availableDecisions: decisions } = params;
  if (!Array.isArray(prefix) || !prefix.length || !prefix.every((arg) => visible(arg, 480))) return;
  if (
    decisions != null &&
    (!Array.isArray(decisions) ||
      !decisions.some((option) => {
        const offered: unknown = option?.acceptWithExecpolicyAmendment?.execpolicy_amendment;
        return (
          Array.isArray(offered) &&
          offered.length === prefix.length &&
          offered.every((arg, i) => arg === prefix[i])
        );
      }))
  )
    return;
  return [...prefix];
}

function workspaceSegments(workspace: string, cwd: string) {
  if (normalize(cwd) !== cwd) return;
  const rel = relative(workspace, cwd);
  if (!rel) return cwd === workspace ? [] : undefined;
  if (isAbsolute(rel)) return;
  const segments = rel.split(sep);
  if (
    segments.some(
      (segment) => segment === ".." || (process.platform === "win32" && /[:]|[. ]$/.test(segment)),
    )
  )
    return;
  return join(workspace, ...segments) === cwd ? segments : undefined;
}

async function directoryIdentity(workspace: string, segments: string[], signal: AbortSignal) {
  let path = workspace;
  const identities: string[] = [];
  for (const segment of ["", ...segments]) {
    signal.throwIfAborted();
    if (segment) path = join(path, segment);
    const stat = await lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || (await realpath(path)) !== path) return;
    identities.push(`${stat.dev}:${stat.ino}`);
  }
  return identities.join("/");
}

export function createCommandApprovals(
  workspace: string,
  confirm: Confirm | undefined,
  emit: (event: CommandApprovalEvent) => void,
) {
  let choice:
    | {
        ref: FileApprovalRef;
        allowSession: boolean;
        computerApproval?: ComputerApprovalRequest;
        prefix?: string[];
        resolve: (decision: Choice, explicit?: true) => void;
      }
    | undefined;
  const seen = new Set<string>();
  let closed = false;
  let turnId: string | undefined;
  let pending:
    | {
        itemId: string;
        turnId: string;
        finish: (decision: Choice) => void;
        show: () => Promise<void>;
      }
    | undefined;

  return {
    decide(answer: DecideCommandApproval) {
      const current = choice;
      if (
        !current ||
        current.ref.approvalKey !== answer.approvalKey ||
        current.ref.itemId !== answer.itemId ||
        current.ref.turnId !== answer.turnId ||
        current.ref.threadId !== answer.threadId ||
        (answer.decision !== "accept" &&
          answer.decision !== "decline" &&
          !(answer.decision === "acceptForSession" && current.allowSession) &&
          !(answer.decision === "allowSimilar" && current.prefix))
      )
        throw new Error("这项命令审批已失效。");
      const request = current.computerApproval;
      if (request) {
        if (answer.decision === "decline" && answer.computerApproval === undefined) {
          choice = undefined;
          current.resolve("decline", true);
          return;
        }
        const scoped = answer.computerApproval;
        if (answer.decision !== "accept" || !matchesComputerApproval(request, scoped))
          throw new Error("这项电脑审批的范围无效。");
        choice = undefined;
        current.resolve({ computerApproval: scoped });
        return;
      }
      if (answer.computerApproval !== undefined) throw new Error("这项命令审批已失效。");
      choice = undefined;
      if (answer.decision === "allowSimilar" && current.prefix) {
        current.resolve({
          acceptWithExecpolicyAmendment: { execpolicy_amendment: current.prefix },
        });
      } else if (answer.decision !== "allowSimilar") current.resolve(answer.decision);
    },
    request(
      packet: Packet,
      reply: (decision: Decision, explicitDecline?: true) => void,
      signal: AbortSignal,
      threadId: string,
      hostAction?: Pick<CommandApprovalPrompt, "command" | "reason"> & {
        computerApproval: ScopedComputerApproval;
      },
    ) {
      const params = packet.params;
      if (
        closed ||
        signal.aborted ||
        !params ||
        !visible(threadId, 100) ||
        params.threadId !== threadId ||
        !visible(params.turnId, 256) ||
        !visible(params.itemId, 256) ||
        (turnId !== undefined && turnId !== params.turnId)
      )
        return reply("decline");
      const { itemId } = params;
      if (pending?.itemId === itemId) pending.finish("decline");
      if (seen.has(itemId) || seen.size >= 256) return reply("decline");
      seen.add(itemId);
      // A scoped computer action can include an exact proposed value.
      // Only this in-process argument selects the larger display envelope.
      const prompt = hostAction
        ? hostAction.command.length > 0 &&
          hostAction.command.length <= 8192 &&
          typeof hostAction.reason === "string" &&
          hostAction.reason.length <= 8192 &&
          // oxlint-disable-next-line no-control-regex -- Reject invisible controls in command approval text.
          !/[\p{Cf}\p{Cs}\u0000-\u0008\u000b-\u001f]/u.test(hostAction.command + hostAction.reason)
          ? {
              command: hostAction.command,
              reason: hostAction.reason,
              cwd: workspace,
              threadId,
              hasRuleSuggestion: false,
            }
          : undefined
        : readPrompt(params, threadId);
      if (!prompt || pending) return reply("decline");
      const scoped = hostAction?.computerApproval;
      if (scoped && (!isComputerApprovalRequest(scoped.request) || confirm))
        return reply("decline");
      const prefix = scoped ? undefined : offeredPrefix(params);
      const segments = workspaceSegments(workspace, prompt.cwd);
      if (!segments) return reply("decline");

      let displayed: FileApprovalRef | undefined;
      let explicitDecline = false;
      let endComputerApprovalTiming: (() => void) | undefined;
      const controller = new AbortController();
      const entry = { itemId, turnId: params.turnId, finish, show: () => show(prompt, segments) };
      pending = entry;
      signal.addEventListener("abort", abort, { once: true });
      if (turnId !== undefined) void entry.show();

      function abort() {
        finish("decline");
      }
      function finish(decision: Choice) {
        if (pending !== entry) return;
        endComputerApprovalTiming?.();
        pending = undefined;
        signal.removeEventListener("abort", abort);
        controller.abort();
        if (displayed) {
          choice?.resolve("decline");
          choice = undefined;
          const request = scoped?.request;
          const approved =
            typeof decision === "object" && "computerApproval" in decision
              ? decision.computerApproval
              : undefined;
          let computerApprovalReceipt: ComputerApprovalReceipt | undefined;
          if (request && !signal.aborted && (approved || explicitDecline)) {
            computerApprovalReceipt = {
              version: 1,
              target: request.target,
              recipient: request.recipient,
              capabilities: request.capabilities,
              decision: approved ? "approved" : "declined",
              scope: approved?.scope,
            };
          }
          emit({
            type: "commandApprovalClosed",
            ...displayed,
            ...(computerApprovalReceipt && { computerApprovalReceipt }),
          });
        }
        if (signal.aborted) return;
        if (typeof decision === "object" && "computerApproval" in decision)
          scoped?.accept(decision.computerApproval);
        else if (scoped && explicitDecline && decision === "decline") reply(decision, true);
        else reply(decision);
      }
      async function show(prompt: Prompt, segments: string[]) {
        if (pending !== entry || closed || turnId !== entry.turnId) return finish("decline");
        try {
          const identity = await directoryIdentity(workspace, segments, controller.signal);
          if (!identity || controller.signal.aborted) return finish("decline");
          let consent: Promise<Choice>;
          if (confirm) {
            consent = confirm(prompt, controller.signal).then((ok) => (ok ? "accept" : "decline"));
          } else {
            const ref = { threadId, turnId: entry.turnId, itemId, approvalKey: randomUUID() };
            const decisions = (params as Record<string, unknown>).availableDecisions;
            const allowSession =
              !scoped && Array.isArray(decisions) && decisions.includes("acceptForSession");
            displayed = ref;
            consent = new Promise((resolve) => {
              choice = {
                ref,
                resolve(decision, explicit) {
                  endComputerApprovalTiming?.();
                  explicitDecline = explicit === true;
                  resolve(decision);
                },
                allowSession,
                computerApproval: scoped?.request,
                prefix,
              };
            });
            if (scoped) endComputerApprovalTiming = beginComputerApprovalTiming();
            emit({
              type: "commandApprovalRequested",
              ...prompt,
              ...ref,
              allowSession,
              ...(prefix && { similarCommandPrefix: [...prefix] }),
              ...(scoped && { computerApproval: scoped.request }),
            });
          }
          const decision = await consent;
          if (
            decision !== "decline" &&
            pending === entry &&
            !closed &&
            !controller.signal.aborted &&
            (await directoryIdentity(workspace, segments, controller.signal)) === identity
          )
            return finish(decision);
        } catch {
          // A failed workspace check or unavailable approval surface declines the request.
        }
        finish("decline");
      }
    },
    bind(id: string) {
      if (closed || turnId !== undefined) return;
      turnId = id;
      void pending?.show();
    },
    complete(itemId: string | undefined) {
      if (!itemId) return;
      if (seen.size < 256) seen.add(itemId);
      if (pending?.itemId === itemId) pending.finish("decline");
    },
    close() {
      closed = true;
      pending?.finish("decline");
    },
  };
}
