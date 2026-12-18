import { isAbsolute, normalize, parse } from "node:path";

// The caller supplies its own already-canonical workspace, never a renderer-selected root.
export function buildApprovalPolicy(cwd: string, reviewer: "user" | "auto_review") {
  if (
    !isAbsolute(cwd) ||
    normalize(cwd) !== cwd ||
    (process.platform === "win32" && parse(cwd).root.length < 2)
  )
    throw new Error("Expected a canonical workspace path");
  return {
    cwd,
    runtimeWorkspaceRoots: [cwd],
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    approvalsReviewer: reviewer,
    config: {
      sandbox_workspace_write: {
        writable_roots: [],
        network_access: false,
        exclude_tmpdir_env_var: true,
        exclude_slash_tmp: true,
      },
    },
  } as const;
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A matched projection is *not* an execution capability. No filesystem lookups on paths
// supplied by the engine (including UNC paths); only accept exact host-owned identity.
export function verifyApprovalPolicyReceipt(
  result: unknown,
  cwd: string,
  reviewer: "user" | "auto_review",
  savedId?: string,
): void {
  const policy = buildApprovalPolicy(cwd, reviewer);
  const thread = record(result) && result.thread;
  const sandbox = record(result) && result.sandbox;
  // Some Windows engines narrow the requested workspace policy to read-only.
  // Keep its original reviewer and on-request policy: writes still require the
  // engine's exact scoped approval; never upgrade this receipt on the client.
  const narrowedReadOnly =
    record(sandbox) &&
    sandbox.type === "readOnly" &&
    sandbox.networkAccess === false &&
    Object.keys(sandbox).length === 2;
  if (
    !record(result) ||
    !record(thread) ||
    typeof thread.id !== "string" ||
    !thread.id ||
    thread.id.trim() !== thread.id ||
    (savedId !== undefined && thread.id !== savedId) ||
    result.cwd !== policy.cwd ||
    thread.cwd !== policy.cwd ||
    !Array.isArray(result.runtimeWorkspaceRoots) ||
    result.runtimeWorkspaceRoots.length !== 1 ||
    result.runtimeWorkspaceRoots[0] !== policy.cwd ||
    result.activePermissionProfile !== null ||
    result.approvalPolicy !== policy.approvalPolicy ||
    result.approvalsReviewer !== policy.approvalsReviewer ||
    !record(sandbox) ||
    (!narrowedReadOnly &&
      (Object.keys(sandbox).length !== 5 ||
        sandbox.type !== "workspaceWrite" ||
        !Array.isArray(sandbox.writableRoots) ||
        sandbox.writableRoots.length !== 0 ||
        sandbox.networkAccess !== false ||
        sandbox.excludeTmpdirEnvVar !== true ||
        sandbox.excludeSlashTmp !== true))
  )
    throw new Error("无法确认引擎返回的项目写入与审批策略，未发送消息。");
}
