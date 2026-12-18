// Complete fixed-engine response for tests that exercise turns, not the handshake itself.
export function readOnlyReceipt(id: string, cwd: string) {
  return {
    thread: { id, cwd },
    cwd,
    runtimeWorkspaceRoots: [cwd],
    activePermissionProfile: null,
    sandbox: { type: "readOnly", networkAccess: false },
    approvalPolicy: "never",
    approvalsReviewer: "user",
  };
}
