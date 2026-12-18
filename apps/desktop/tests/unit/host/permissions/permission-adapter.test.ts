import { resolve } from "node:path";
import {
  buildApprovalPolicy,
  verifyApprovalPolicyReceipt,
} from "@host/codex/turns/autoReviewCandidate.ts";
import { expect, test, vi } from "vite-plus/test";
import { inspectAutoReviewPrerequisites } from "@host/codex/turns/permissionAdapter.ts";

test.each([
  ["elevated", "ready", "execution-boundary-unverified"],
  ["unelevated", "ready", "sandbox-not-elevated"],
  ["elevated", "updateRequired", "updateRequired"],
  ["elevated", "notConfigured", "notConfigured"],
  ["elevated", "future-status", "unknown"],
  [undefined, "ready", "unknown"],
])(
  "read-only preflight never authorizes auto-review (%s / %s)",
  async (sandbox, status, reason) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ config: { windows: { sandbox } } })
      .mockResolvedValueOnce({ status });
    expect(await inspectAutoReviewPrerequisites("win32", "project", request)).toEqual({
      available: false,
      reason,
    });
    expect(request.mock.calls).toEqual([
      ["config/read", { cwd: "project", includeLayers: false }],
      ["windowsSandbox/readiness", {}],
    ]);
  },
);

test("unsupported platforms and failed inspection do not install, retry or disclose diagnostics", async () => {
  const request = vi.fn().mockRejectedValue(new Error("private config"));
  expect(await inspectAutoReviewPrerequisites("linux", "project", request)).toEqual({
    available: false,
    reason: "unsupported-platform",
  });
  expect(request).not.toHaveBeenCalled();
  expect(await inspectAutoReviewPrerequisites("win32", "project", request)).toEqual({
    available: false,
    reason: "unknown",
  });
  expect(request).toHaveBeenCalledTimes(1);
});

const cwd = resolve("owned-project");
const sandbox = {
  type: "workspaceWrite",
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: true,
  excludeSlashTmp: true,
};
const good = {
  cwd,
  thread: { cwd, id: "owned" },
  runtimeWorkspaceRoots: [cwd],
  activePermissionProfile: null,
  approvalPolicy: "on-request",
  approvalsReviewer: "auto_review",
  sandbox,
};

test.each(["user", "auto_review"] as const)(
  "accepts a narrower Windows read-only receipt only with the exact %s on-request reviewer",
  (reviewer) => {
    const narrowed = {
      ...good,
      approvalsReviewer: reviewer,
      sandbox: { type: "readOnly", networkAccess: false },
    };
    expect(() => verifyApprovalPolicyReceipt(narrowed, cwd, reviewer, "owned")).not.toThrow();
    expect(() =>
      verifyApprovalPolicyReceipt(
        narrowed,
        cwd,
        reviewer === "user" ? "auto_review" : "user",
        "owned",
      ),
    ).toThrow();
    expect(() =>
      verifyApprovalPolicyReceipt({ ...narrowed, approvalPolicy: "never" }, cwd, reviewer, "owned"),
    ).toThrow();
    expect(() =>
      verifyApprovalPolicyReceipt(
        { ...narrowed, sandbox: { type: "readOnly", networkAccess: true } },
        cwd,
        reviewer,
        "owned",
      ),
    ).toThrow();
  },
);
test("the policy uses the pinned wire fields and checks the reviewer", () => {
  expect(buildApprovalPolicy(cwd, "auto_review")).toEqual({
    cwd,
    runtimeWorkspaceRoots: [cwd],
    sandbox: "workspace-write",
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    config: {
      sandbox_workspace_write: {
        writable_roots: [],
        network_access: false,
        exclude_tmpdir_env_var: true,
        exclude_slash_tmp: true,
      },
    },
  });
  expect(verifyApprovalPolicyReceipt(good, cwd, "auto_review")).toBeUndefined();
  expect(verifyApprovalPolicyReceipt(good, cwd, "auto_review", "owned")).toBeUndefined();
  expect(() => buildApprovalPolicy("relative/project", "auto_review")).toThrow();
  expect(() => verifyApprovalPolicyReceipt(good, cwd, "user")).toThrow();
});
test.each(
  Object.entries({
    "missing receipt": null,
    "missing sandbox": { ...good, sandbox: undefined },
    "approval never": { ...good, approvalPolicy: "never" },
    "wrong reviewer": { ...good, approvalsReviewer: "user" },
    "different enum": { ...good, approvalsReviewer: "guardian_subagent" },
    "sandbox type": { ...good, sandbox: { ...sandbox, type: "dangerFullAccess" } },
    "missing network": { ...good, sandbox: { ...sandbox, networkAccess: undefined } },
    "extra policy field": { ...good, sandbox: { ...sandbox, policyOverride: true } },
    "network enabled": { ...good, sandbox: { ...sandbox, networkAccess: true } },
    "added root": { ...good, sandbox: { ...sandbox, writableRoots: [cwd] } },
    "env tmp allowed": { ...good, sandbox: { ...sandbox, excludeTmpdirEnvVar: false } },
    "slash tmp allowed": { ...good, sandbox: { ...sandbox, excludeSlashTmp: false } },
    profile: { ...good, activePermissionProfile: { id: "other" } },
    "thread cwd": { ...good, thread: { id: "owned", cwd: "other" } },
    "response cwd": { ...good, cwd: "other" },
    "additional runtime root": { ...good, runtimeWorkspaceRoots: [cwd, cwd] },
    "wrong root": { ...good, runtimeWorkspaceRoots: ["other"] },
    "wrong resumed thread": { ...good, thread: { cwd, id: "other" } },
  }),
)("candidate rejects %s", (_name, result) => {
  expect(() => verifyApprovalPolicyReceipt(result, cwd, "auto_review", "owned")).toThrow(
    "未发送消息",
  );
});
