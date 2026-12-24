import { fitsAgentText } from "../../../shared/conversation/agentText.ts";
import { randomUUID } from "node:crypto";
import type { ApprovalRoute, HostApproval, HostChoice } from "@shared/conversation/hostApproval.ts";
import { desktopApprovalPreviewError } from "./desktopApprovalPreview.ts";

export function windowApprovals(
  present: (request: HostApproval) => Promise<HostChoice>,
  dismiss: (id: string) => void,
  windowSignal: AbortSignal,
  reviewDelegation?: (
    route: ApprovalRoute,
    title: string,
    details: string,
    owner: AbortSignal,
    local: () => Promise<HostChoice>,
  ) => Promise<HostChoice>,
) {
  async function ask(
    title: string,
    details: string,
    signal: AbortSignal,
    allowSession = false,
    route?: ApprovalRoute,
    inbound = false,
  ): Promise<HostChoice> {
    if (
      signal.aborted ||
      windowSignal.aborted ||
      !title.trim() ||
      title.length > 100 ||
      !details.trim() ||
      (inbound ? !fitsAgentText(details) : details.length > 16384) ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title) ||
      details.split(/\r?\n|\t/).some((line) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line))
    )
      return "deny";
    const owner = AbortSignal.any([signal, windowSignal, AbortSignal.timeout(60000)]);
    const id = randomUUID();
    const cancelled = Promise.withResolvers<HostChoice>();
    const cancel = () => cancelled.resolve("deny");
    owner.addEventListener("abort", cancel, { once: true });
    try {
      const local = () =>
        present({ type: "hostApproval", id, title, details, allowSession, route });
      const choice = await Promise.race([
        route?.kind === "a2a" && !allowSession && reviewDelegation
          ? reviewDelegation(route, title, details, owner, local)
          : local(),
        cancelled.promise,
      ]);
      return !owner.aborted && (choice === "once" || (allowSession && choice === "session"))
        ? choice
        : "deny";
    } catch {
      return "deny";
    } finally {
      owner.removeEventListener("abort", cancel);
      try {
        dismiss(id);
      } catch {
        // The WebView may already be gone during window shutdown.
      }
    }
  }
  return {
    ask(
      this: void,
      title: string,
      details: string,
      signal: AbortSignal,
      allowSession = false,
      route?: ApprovalRoute,
    ) {
      return ask(title, details, signal, allowSession, route);
    },
    askInbound(this: void, name: string, text: string, signal: AbortSignal) {
      return ask(
        `允许将来自「${name}」的 A2A 任务发送给当前供应商并返回结果？`,
        text,
        signal,
        false,
        undefined,
        true,
      );
    },
    async confirmDesktopAction(
      this: void,
      { title, message }: { title: string; message: string },
      signal: AbortSignal,
    ) {
      if (desktopApprovalPreviewError(message)) return false;
      return (await ask(title, message, signal)) === "once";
    },
    async confirmGitUnstage(this: void, root: string, path: string, signal: AbortSignal) {
      if (
        !root ||
        !path ||
        root.length + path.length > 512 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(root + path)
      )
        return false;
      return (await ask("允许取消暂存？", "项目：" + root + "\n文件：" + path, signal)) === "once";
    },
    async confirmBoundedGitMutation(
      this: void,
      root: string,
      title: string,
      details: string,
      signal: AbortSignal,
    ) {
      // ask bounds the complete approval, including the repository and staged paths.
      return (await ask(title, root + "\n\n" + details, signal)) === "once";
    },
  };
}

export type ConfirmGitUnstage = (
  workspacePath: string,
  path: string,
  signal: AbortSignal,
) => Promise<boolean>;
export type ConfirmBoundedGitMutation = (
  root: string,
  title: string,
  details: string,
  signal: AbortSignal,
) => Promise<boolean>;
