// Fixed host receipts carried by App Server result items in both live and restored turns.
export const computerStepReceipts = {
  needsConnection:
    "没有已共享的本机 Chrome 标签页。请在「设置中心 → 浏览器 → 电脑操控 → 日常 Chrome」中选择窗口和标签页，然后重试。",
  declined: "The action was declined. Do not retry automatically.",
  authorizationExpired:
    "The computer authorization is no longer valid. Do not retry automatically.",
  interrupted: "The computer task was interrupted. Do not retry automatically.",
} as const;

export type ComputerStepOutcome =
  | keyof typeof computerStepReceipts
  | "notFound"
  | "paused"
  | "previouslyPaused"
  | "sessionExpired"
  | "nativeRefused"
  | "nativeUnverified"
  | "nativeReadbackFailed"
  | "nativeUnverifiedReadbackFailed"
  | "browserInterrupted"
  | "browserFailed"
  | "unverified";

const nativeActions = new Set([
  "capture",
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "drag",
  "drag_path",
  "scroll",
  "type",
  "key",
  "set_value",
  "wait",
  "wait_until",
  "sequence",
  "list_apps",
  "list_windows",
  "launch_app",
  "focus_app",
]);
const browserInputReceipts = new Set(["click", "click_at_xy", "drag", "move_path", "fill_input"]);
const browserReadbacks = new Set(["page_info", "capture_screenshot", "dialog_info"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A read-only request can be shown as a pending check, but does not establish a recovery.
export function isComputerReadback(tool: unknown, args: unknown): boolean {
  if (!isRecord(args)) return false;
  if (tool === "computer_use") return args.action === "capture";
  return (
    tool === "browser_exec" &&
    Array.isArray(args.actions) &&
    args.actions.length === 1 &&
    isRecord(args.actions[0]) &&
    typeof args.actions[0].action === "string" &&
    browserReadbacks.has(args.actions[0].action)
  );
}

export function readComputerStepOutcome(
  content: unknown,
  tool: unknown,
  failed: boolean,
): ComputerStepOutcome | undefined {
  if (!isComputerToolName(tool) || !Array.isArray(content) || content.length > 2) return;
  let text: string | undefined;
  let hasImage = false;
  for (const part of content) {
    if (part?.type === "inputText" && typeof part.text === "string" && text === undefined) {
      text = part.text;
    } else if (part?.type === "inputImage" && typeof part.imageUrl === "string" && !hasImage) {
      hasImage = true;
    } else return;
  }
  if (text === undefined) return;
  if (failed) {
    if (text === computerStepReceipts.declined) return "declined";
    if (text === computerStepReceipts.authorizationExpired) return "authorizationExpired";
    if (text === computerStepReceipts.interrupted) return "interrupted";
  }
  if (!failed && tool === "browser_exec" && text === computerStepReceipts.needsConnection)
    return "needsConnection";
  if (!text.startsWith("{")) return;
  try {
    const receipt = JSON.parse(text);
    if (
      tool === "computer_use" &&
      receipt?.ok === false &&
      receipt.verdict?.status === "refused" &&
      (receipt.code === "window_not_found" || receipt.code === "app_not_installed")
    )
      return "notFound";
    if (
      tool === "computer_use" &&
      typeof receipt?.action === "string" &&
      nativeActions.has(receipt.action)
    ) {
      const failedReadback =
        isRecord(receipt.followup_capture_error) &&
        typeof receipt.followup_capture_error.code === "string" &&
        typeof receipt.followup_capture_error.detail === "string";
      if (
        typeof receipt.ok === "boolean" &&
        receipt.verdict?.status === "unverified" &&
        receipt.do_not_replay === true
      )
        return failedReadback ? "nativeUnverifiedReadbackFailed" : "nativeUnverified";
      if (receipt.ok === true && failedReadback) return "nativeReadbackFailed";
      if (receipt.ok === false && receipt.verdict?.status === "refused") return "nativeRefused";
    }
    // The dedicated browser wraps page content in results; ordinary Chrome returns its receipt at the top level.
    if (
      tool === "browser_exec" &&
      typeof receipt?.success === "boolean" &&
      typeof receipt.session === "string" &&
      Array.isArray(receipt.results)
    ) {
      if (!receipt.success && receipt.do_not_replay === true && receipt.paused === true) {
        // The browser can close the dialog before the interruption receipt is sent.
        const dialog = receipt.dialog;
        return typeof dialog?.dialog_id === "string" &&
          dialog.dialog_id &&
          typeof dialog.tab_id === "string" &&
          dialog.tab_id
          ? "paused"
          : "previouslyPaused";
      }
      if (
        !receipt.success &&
        receipt.do_not_replay === true &&
        receipt.status === "session_expired"
      )
        return "sessionExpired";
      if (
        !receipt.success &&
        receipt.do_not_replay === true &&
        receipt.verdict?.status === "unverified" &&
        typeof receipt.interrupted_action === "string"
      )
        return "browserInterrupted";
      if (!receipt.success && typeof receipt.error === "string" && receipt.error)
        return "browserFailed";
      // Only inspect fixed host envelopes, never values from js/extract/page_info.
      if (
        receipt.results.some((result: unknown) => {
          if (!isRecord(result) || typeof result.action !== "string" || !isRecord(result.value))
            return false;
          const { action, value } = result;
          if (action === "goto_url" || action === "new_tab")
            return (
              value.redirected === true &&
              value.do_not_replay === true &&
              isRecord(value.verdict) &&
              value.verdict.status === "unverified"
            );
          return (
            browserInputReceipts.has(action) &&
            value.dispatched === true &&
            (action === "fill_input" ? value.verified === false : !Object.hasOwn(value, "verified"))
          );
        })
      )
        return "unverified";
      // A skipped batch may have no error string. Preserve any uncertain prior effect above.
      if (!receipt.success && typeof receipt.skipped_action === "string" && receipt.skipped_action)
        return "browserFailed";
    }
    if (
      tool === "browser_exec" &&
      (((receipt?.action === "goto_url" || receipt?.action === "open_url") &&
        (receipt.result === "navigation_unverified" || receipt.result === "window_not_ready")) ||
        (receipt?.action === "launch" && Array.isArray(receipt.windows) && !receipt.windows.length))
    )
      return "unverified";
  } catch {
    // Computer observations can contain plain text instead of a structured receipt.
  }
}

export function isComputerToolName(name: unknown): name is "computer_use" | "browser_exec" {
  return name === "computer_use" || name === "browser_exec";
}
