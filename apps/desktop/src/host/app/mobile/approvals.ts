import { randomUUID } from "node:crypto";
import type {
  DecideCommandApproval,
  DecideFileApproval,
  DesktopConversationEvent,
} from "@shared/conversation/conversation.ts";
import {
  isMobileApprovalDecision,
  isMobileCommandReview,
  type MobileApproval,
  type MobileApprovalDecision,
} from "@codexbun/mobile-protocol/chats";
import type { ToolChoice } from "../../codex/resources/pluginToolConsent.ts";

import {
  type ComputerApprovalWireVersion,
  isWireComputerApprovalAnswer,
  projectComputerApproval,
  isComputerApprovalRequest,
  matchesComputerApproval,
  type ComputerApprovalAnswer,
  type ComputerApprovalRequest,
} from "@codexbun/mobile-protocol/computerApproval";

type Decision = MobileApprovalDecision | ComputerApprovalAnswer;
export type ApprovalHost = {
  decideCommandApproval?(this: void, answer: DecideCommandApproval): unknown;
  decideFileApproval?(this: void, answer: DecideFileApproval): unknown;
};

export function mobileApprovals(host: ApprovalHost, ownerSignal?: AbortSignal) {
  const sideThreads = new Map<string, string>();
  const pending = new Map<
    string,
    {
      path: string;
      thread: string;
      requestId?: string;
      row: MobileApproval;
      scoped?: ComputerApprovalRequest;
      current?: () => boolean;
      delegationAt?: number;
      decide: (decision: Decision) => unknown;
    }
  >();
  function observe({ event, workspacePath: path, requestId }: DesktopConversationEvent) {
    if (event.type === "commandApprovalClosed" || event.type === "fileApprovalClosed") {
      pending.delete(event.approvalKey);
      return;
    }
    if (event.type === "completed" || event.type === "interrupted" || event.type === "error") {
      for (const [id, entry] of pending)
        if (entry.path === path && entry.requestId === requestId) pending.delete(id);
      return;
    }
    if (event.type !== "commandApprovalRequested" && event.type !== "fileApprovalRequested") return;
    const command = event.type === "commandApprovalRequested";
    const scoped = command ? event.computerApproval : undefined;
    if (!(command ? host.decideCommandApproval : host.decideFileApproval) || pending.size >= 128)
      return;
    const details =
      command && scoped
        ? event.command
        : [
            event.reason,
            ...(command
              ? [event.cwd, event.command]
              : event.changes.map((change) => {
                  const label = { add: "新增", update: "修改", delete: "删除" }[change.operation];
                  const moved =
                    change.operation === "update" && change.movePath ? " → " + change.movePath : "";
                  return label + " " + change.path + moved + "\n" + change.diff;
                })),
          ]
            .filter(Boolean)
            .join("\n\n");
    if (!details) return;
    const commandReview =
      command && !scoped
        ? { command: event.command, cwd: event.cwd, reason: event.reason }
        : undefined;
    const unrenderable = commandReview !== undefined && !isMobileCommandReview(commandReview);
    const desktopOnly =
      unrenderable ||
      details.length > 64000 ||
      (scoped !== undefined && !isComputerApprovalRequest(scoped));
    const fileOperations = { add: 0, update: 0, move: 0, delete: 0 };
    if (!command && !desktopOnly) {
      for (const change of event.changes) {
        if (change.operation === "update" && change.movePath) fileOperations.move++;
        else fileOperations[change.operation]++;
      }
    }
    const { threadId, turnId, itemId, approvalKey: id } = event;
    pending.set(id, {
      path,
      thread: threadId,
      requestId,
      scoped,
      row: {
        id,
        kind: command ? "command" : "file",
        ...(!command && !desktopOnly && event.changes.length > 0 && { fileOperations }),
        ...(!desktopOnly && commandReview && { commandReview }),
        ...(command &&
          !scoped &&
          !desktopOnly &&
          event.similarCommandPrefix?.length && {
            similarCommandPrefix: event.similarCommandPrefix,
          }),
        title: scoped ? "电脑操作" : command ? "执行命令" : "修改文件",
        details: unrenderable
          ? "此请求无法在手机上完整显示，请在电脑上审阅。"
          : desktopOnly
            ? "内容较长，请在电脑上查看完整请求后批准。"
            : details,
        ...(desktopOnly && { desktopOnly: true }),
      },
      decide: (decision) => {
        const ref = { workspacePath: path, requestId, threadId, turnId, itemId, approvalKey: id };
        if (command)
          return typeof decision === "string"
            ? host.decideCommandApproval!({ ...ref, decision })
            : host.decideCommandApproval!({
                ...ref,
                decision: "accept",
                computerApproval: decision,
              });
        else if (decision === "accept" || decision === "decline")
          host.decideFileApproval!({ ...ref, decision });
      },
    });
  }
  async function reviewTool(
    path: string,
    thread: string,
    details: string,
    signal: AbortSignal,
    local?: (owner: AbortSignal) => Promise<ToolChoice>,
    current = () => true,
    allowSession = false,
    delegationTitle?: string,
  ): Promise<ToolChoice> {
    if (signal.aborted || ownerSignal?.aborted || !current()) return "deny";
    if (pending.size >= 128) return delegationTitle && local ? local(signal) : "deny";
    const id = randomUUID(),
      owner = new AbortController();
    const lifetime = AbortSignal.any([
      signal,
      owner.signal,
      AbortSignal.timeout(60_000),
      ...(ownerSignal ? [ownerSignal] : []),
    ]);
    const remote = Promise.withResolvers<ToolChoice>();
    lifetime.addEventListener("abort", () => remote.resolve("deny"), { once: true });
    pending.set(id, {
      path,
      thread,
      current,
      ...(delegationTitle && { delegationAt: Date.now() }),
      row: {
        id,
        ...(!delegationTitle && { kind: "plugin" as const }),
        title: delegationTitle ?? "插件调用",
        details,
        allowSession: !delegationTitle && allowSession,
      },
      decide(decision) {
        if (lifetime.aborted || !current()) throw Error("rejected");
        remote.resolve(
          decision === "acceptForSession" ? "session" : decision === "accept" ? "once" : "deny",
        );
      },
    });
    try {
      return local ? await Promise.race([remote.promise, local(lifetime)]) : await remote.promise;
    } finally {
      pending.delete(id);
      owner.abort();
    }
  }
  return {
    delegationRequests() {
      return [...pending.values()].flatMap(({ path, thread, delegationAt, current }) =>
        delegationAt !== undefined && current?.() ? [{ path, thread, at: delegationAt }] : [],
      );
    },
    sideApprovalThreads(path: string) {
      return [
        ...new Set(
          [...pending.values()]
            .filter(
              (entry) =>
                entry.path === path &&
                sideThreads.get(entry.thread) === path &&
                entry.current?.() !== false,
            )
            .map((entry) => entry.thread),
        ),
      ];
    },
    markSideThread(path: string, thread: string) {
      sideThreads.set(thread, path);
      while (sideThreads.size > 256) sideThreads.delete(sideThreads.keys().next().value!);
    },
    observe,
    list(path: string, thread: string, version?: ComputerApprovalWireVersion) {
      return [...pending.values()]
        .filter(
          (entry) => entry.path === path && entry.thread === thread && entry.current?.() !== false,
        )
        .map((entry) => {
          const { row, scoped } = entry;
          if (scoped) {
            if (row.desktopOnly) return row;
            if (version !== undefined)
              return { ...row, computerApproval: projectComputerApproval(scoped, version) };
            return {
              ...row,
              details: "请在支持此审批的手机或电脑上审阅。",
              desktopOnly: true as const,
            };
          }
          return row;
        });
    },
    decide(
      path: string,
      thread: string,
      id: unknown,
      decision: unknown,
      version?: ComputerApprovalWireVersion,
    ) {
      const entry = typeof id === "string" && pending.get(id);
      if (!entry || entry.path !== path || entry.thread !== thread || entry.current?.() === false)
        throw Error("rejected");
      if (entry.scoped) {
        const { scoped } = entry;
        const valid =
          decision === "decline" ||
          (!entry.row.desktopOnly &&
            isWireComputerApprovalAnswer(decision, version) &&
            matchesComputerApproval(scoped, decision));
        if (!valid) throw Error("rejected");
        entry.decide(decision as Decision);
        pending.delete(entry.row.id);
        return { answered: true };
      }
      if (
        !isMobileApprovalDecision(decision) ||
        (entry.row.desktopOnly && decision !== "decline") ||
        (decision === "allowSimilar" && !entry.row.similarCommandPrefix?.length) ||
        (decision === "acceptForSession" && !entry.row.allowSession)
      )
        throw Error("rejected");
      entry.decide(decision);
      pending.delete(entry.row.id);
      return { answered: true };
    },
    async confirmComputerReview(
      path: string,
      thread: string,
      title: string,
      details: string,
      signal: AbortSignal,
      current: () => boolean,
    ): Promise<boolean> {
      if (signal.aborted || ownerSignal?.aborted || !current() || pending.size >= 128) return false;
      const id = randomUUID();
      const owner = new AbortController();
      const lifetime = AbortSignal.any([
        signal,
        owner.signal,
        AbortSignal.timeout(60_000),
        ...(ownerSignal ? [ownerSignal] : []),
      ]);
      const result = Promise.withResolvers<boolean>();
      lifetime.addEventListener("abort", () => result.resolve(false), { once: true });
      pending.set(id, {
        path,
        thread,
        current: () => !lifetime.aborted && current(),
        row: { id, title, details },
        decide(decision) {
          if (lifetime.aborted || !current() || (decision !== "accept" && decision !== "decline"))
            throw Error("rejected");
          result.resolve(decision === "accept");
        },
      });
      try {
        const confirmed = await result.promise;
        return confirmed && !lifetime.aborted && current();
      } finally {
        pending.delete(id);
        owner.abort();
      }
    },
    reviewPlugin(
      path: string,
      thread: string,
      details: string,
      signal: AbortSignal,
      local?: (owner: AbortSignal) => Promise<ToolChoice>,
      current?: () => boolean,
      allowSession = false,
    ) {
      return reviewTool(path, thread, details, signal, local, current, allowSession);
    },
    reviewDelegation(
      path: string,
      thread: string,
      title: string,
      details: string,
      signal: AbortSignal,
      local: () => Promise<ToolChoice>,
      current: () => boolean,
    ) {
      return reviewTool(path, thread, details, signal, local, current, false, title);
    },
  };
}
