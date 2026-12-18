export type MainChatPermissionMode =
  | "read-only"
  | "request-approval"
  | "auto-review"
  | "full-access";

export function preferredApprovalMode(modes: readonly MainChatPermissionMode[]) {
  return (
    modes.find((mode) => mode === "request-approval") ??
    modes.find((mode) => mode === "auto-review")
  );
}
