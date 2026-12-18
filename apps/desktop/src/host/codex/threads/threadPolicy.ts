import { realpath } from "node:fs/promises";
import { isAbsolute, parse } from "node:path";
import type { Packet } from "../client/appServer.ts";
import { buildApprovalPolicy, verifyApprovalPolicyReceipt } from "../turns/autoReviewCandidate.ts";

import { resolveSendPolicy, type SendPolicy } from "../turns/permissionAdapter.ts";
export type { SendPolicy } from "../turns/permissionAdapter.ts";

export function threadPolicy(cwd: string, mode: SendPolicy) {
  const policy = resolveSendPolicy(mode);
  if (policy === "request-approval" || policy === "auto-review")
    return buildApprovalPolicy(cwd, policy === "auto-review" ? "auto_review" : "user");
  return {
    sandbox: policy === "full-access" ? "danger-full-access" : "read-only",
    approvalPolicy: "never",
    approvalsReviewer: "user",
    runtimeWorkspaceRoots: [cwd],
  };
}

// Check the execution receipt before exposing a live conversation or a send handle.
export async function verifyThreadPolicy(
  result: Packet["result"],
  cwd: string,
  mode: SendPolicy,
  savedId?: string,
) {
  if (!result) throw new Error("Missing Codex thread policy receipt");
  const id = result.thread?.id;
  if (
    typeof id !== "string" ||
    !id.trim() ||
    id !== id.trim() ||
    (savedId !== undefined && id !== savedId)
  )
    throw new Error("Missing or mismatched Codex thread ID");
  if (mode === "request-approval" || mode === "auto-review") {
    verifyApprovalPolicyReceipt(
      result,
      cwd,
      mode === "auto-review" ? "auto_review" : "user",
      savedId,
    );
    return id;
  }
  const roots = result.runtimeWorkspaceRoots;
  const sandboxMatches =
    mode === "full-access"
      ? result.sandbox?.type === "dangerFullAccess" && Object.keys(result.sandbox).length === 1
      : result.sandbox?.type === "readOnly" && result.sandbox.networkAccess === false;
  if (
    !sandboxMatches ||
    result.approvalPolicy !== "never" ||
    result.approvalsReviewer !== "user" ||
    result.activePermissionProfile !== null ||
    !Array.isArray(roots) ||
    roots.length !== 1
  )
    throw new Error(
      mode === "read-only"
        ? "无法确认只读、禁网和用户审批策略，未发送消息。"
        : "无法确认本次完全访问策略，未发送消息。",
    );
  for (const path of new Set([result.cwd, result.thread?.cwd, roots[0]])) {
    if (
      typeof path !== "string" ||
      !isAbsolute(path) ||
      (process.platform === "win32" && parse(path).root.length < 2) ||
      (await realpath(path).catch(() => undefined)) !== cwd
    )
      throw new Error("Mismatched workspace directory from Codex thread");
  }
  return id;
}
