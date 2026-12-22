import { computerStepReceipts } from "@shared/computer/computerStepOutcome.ts";
import type { MainChatPermissionMode } from "@shared/settings/permissions.ts";
import { validateComputerFrame } from "./computerFrame.ts";

export type DesktopToolSpec = {
  type?: "function";
  name: string;
  description: string;
  inputSchema: object;
  deferLoading?: false;
};

export type ComputerRecipient = {
  id: string;
  label: string;
  reusable?: true;
  /** Verified lifetime of the engine connection; never persisted. */
  sessionId?: string;
};

export type ComputerActionReviewInput = {
  /** Original user instruction and a bounded, adapter-preflighted action. */
  userInstruction: string;
  target: string;
  command: string;
  capabilities: readonly import("@codexbun/mobile-protocol/computerApproval").ComputerApprovalCapability[];
};
export type ReviewComputerAction = (
  input: Omit<ComputerActionReviewInput, "userInstruction">,
  signal: AbortSignal,
) => Promise<"allow" | "deny" | "uncertain" | "unavailable">;

export type DesktopToolRequest = {
  /** Host-verified model and service identity for computer disclosures. */
  computerRecipient?: ComputerRecipient;
  computerRecipientSignal?: AbortSignal;
  /** Verified engine thread policy set by the host after accepting its receipt. */
  computerPermissionMode?: MainChatPermissionMode;
  /** In-process only: the workspace publishes these approvals outside the engine event stream. */
  observeComputerApproval?: (
    event: import("@shared/conversation/conversation.ts").CommandApprovalEvent,
  ) => void;
  computerActionReview?: {
    model: string;
    /** One review function per originating user turn. */
    run: ReviewComputerAction;
  };
  name: string;
  arguments: unknown;
  threadId: string;
  turnId: string;
  callId: string;
  /**
   * In-process only. Opt in before preflight only while every external dispatch path is tracked.
   * The returned function releases this tracking window before an opaque handoff, without
   * clearing any positive dispatch evidence.
   */
  enableDispatchTracking?: () => void | (() => void);
  /** In-process only. Record dispatch at the last point before a validated action may take effect. */
  markDispatched?: () => void;
  /** Host-provided attachment data, never part of model arguments or the response. */
  themeImages?: readonly string[];
};

export type DesktopTools = {
  specs: readonly DesktopToolSpec[];
  call: (request: DesktopToolRequest, signal: AbortSignal) => Promise<unknown>;
};

// Observation identity is trusted host metadata; it does not enter the tool payload.
export type ComputerScreen = { key: string; resetAfter?: boolean } | "reset";
export const MAX_COMPUTER_TEXT_BYTES = 131072;

export class ComputerObservation {
  readonly text: string;
  readonly image?: string;
  readonly screen?: ComputerScreen;
  constructor(text: string, image?: string, screen?: ComputerScreen) {
    if (image !== undefined) {
      try {
        validateComputerFrame(image);
      } catch {
        throw new DesktopToolError("computer_screenshot_invalid");
      }
    }
    if (Buffer.byteLength(text) > MAX_COMPUTER_TEXT_BYTES)
      throw new DesktopToolError("computer_stopped");
    this.text = text;
    this.image = image;
    this.screen = screen;
  }
}

const desktopToolErrors = {
  computer_stopped: "Computer operation stopped. Delivery may be uncertain.",
  extension_viewport_changed:
    "Coordinate input requires fresh page_info and an authorized screenshot of the same tab, with a matching viewport ID and coordinates inside that viewport. No input was dispatched.",
  extension_capture_not_allowed:
    "No approved screenshot is ready for this tab. The user can capture one in the CodexBun Chrome popup. Do not switch tools or tabs to obtain it.",
  computer_screenshot_unavailable:
    "The selected window could not provide a screenshot. This screenshot was not sent.",
  computer_screenshot_window_unverified:
    "The screenshot safety check could not verify this window or its controls. This screenshot was not sent.",
  computer_screenshot_window_not_visible:
    "The selected window was covered or not fully visible on a single display. This screenshot was not sent.",
  computer_screenshot_window_render:
    "The selected window did not render a complete screenshot. This screenshot was not sent.",
  computer_screenshot_window_changed:
    "The selected window changed before the screenshot could be sent. This screenshot was not sent.",
  computer_screenshot_invalid:
    "The captured image did not pass validation. This screenshot was not sent.",
  computer_stopped_before_action:
    "The computer operation stopped before launching an app or sending UI input.",
  codex_project_required:
    "This operation requires a project linked to Codex in Settings → Projects.",
  invalid_arguments: "Desktop tool arguments are invalid.",
  daily_chrome_window_unverified:
    "No daily Chrome window has been verified for this turn. This request was not dispatched. Discover without pid or window_id lists candidates; if there are multiple, recheck the intended pair with discover before page_info.",
  daily_chrome_profile_unavailable:
    "The ordinary Chrome profile selected in Settings is unavailable. Chrome was not launched.",
  daily_chrome_profile_changed:
    "The ordinary Chrome profile changed after the launch was prepared. Chrome was not launched.",
  daily_chrome_picker_profile_conflict:
    "Settings already select an ordinary Chrome profile. profileSide and profileIndex require Chrome’s normal startup and a picker verified in this turn.",
  invalid_theme:
    "Invalid theme parameters. Transparency is an integer from 0 (opaque) to 100 (clear).",
  theme_image_required: "No readable PNG or JPEG attachment at this index in this chat.",
  theme_required: "This chat has no generated theme yet.",
  project_not_found: "The project is not registered or accessible.",
  migration_fork_unconfirmed:
    "The previous migration fork has no confirmed receipt. No new fork was requested.",
  thread_not_found: "The chat is not available in the specified project.",
  thread_catalog_incomplete:
    "The project chat list is incomplete. The requested chat could not be verified.",
  busy: "The target is busy.",
  confirmation_required: "The desktop window could not obtain the required confirmation.",
  confirmation_preview_too_long:
    "The confirmation preview exceeds 1000 UTF-16 code units. The action was not dispatched.",
  confirmation_preview_too_many_lines:
    "The confirmation preview exceeds 16 lines. The action was not dispatched.",
  declined: computerStepReceipts.declined,
  computer_authorization_expired: computerStepReceipts.authorizationExpired,
  computer_interrupted: computerStepReceipts.interrupted,
  extension_share_lost:
    "The Chrome extension share for this turn could not be reverified. The share may have ended or changed, or the extension may be disconnected. The user can check sharing on the intended tab in the CodexBun extension. Further extension access requires a new turn. Do not replay input or switch profiles, routes, or tabs.",
  changed: "The target changed.",
  not_allowed: "The desktop tool is not allowed to act on this target.",
  browser_running_no_selected_page: "This running dedicated browser session has no selected page.",
  browser_no_selected_page:
    "This dedicated browser session has no selected page. No browser was launched. A page read requires a selected page.",
  extension_extract_limit:
    "Browser extract limit must be an integer from 1 to 2000; the default is 2000.",
  extension_extract_offset:
    "Browser extract offset must be an integer from 0 to 8191; the default is 0. Results include next_offset when another segment is available.",
  web_extract_target:
    "Web extraction requires a public HTTP(S) address without credentials or a custom port.",
  web_extract_unavailable:
    "The public page did not return readable static text within the allowed limits.",
  unavailable: "Desktop tool unavailable.",
} as const;

export type DesktopToolErrorCode = keyof typeof desktopToolErrors;

const invalidArgumentDetails = {
  extension_browser_binding:
    'Chrome extension requests require top-level profile="user" and target="extension". A page_id does not grant access. No browser action was dispatched. Do not switch profiles or routes after a refusal.',
  native_capture_fields:
    "Capture does not accept window_title or raise_window. Capture cannot bring a window to the front (bring_to_front=true). To find a specific window, list_windows can filter by title and return a matching pid and window_id. Only focus_app accepts raise_window. No capture was dispatched.",
} as const;

type InvalidArgumentDetail = keyof typeof invalidArgumentDetails;

export function desktopToolErrorMessage(
  code: DesktopToolErrorCode,
  detail?: InvalidArgumentDetail,
) {
  if (code === "invalid_arguments" && detail && Object.hasOwn(invalidArgumentDetails, detail))
    return invalidArgumentDetails[detail];
  return Object.hasOwn(desktopToolErrors, code) ? desktopToolErrors[code] : undefined;
}

export class DesktopToolError extends Error {
  readonly code: DesktopToolErrorCode;
  declare readonly detail?: InvalidArgumentDetail;

  constructor(code: DesktopToolErrorCode, detail?: InvalidArgumentDetail) {
    super(desktopToolErrorMessage(code, detail) ?? desktopToolErrors.unavailable);
    this.name = "DesktopToolError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

// Both outcomes are terminal authorization blocks, not fallback opportunities.
export function isComputerAuthorizationBlocked(error: unknown): boolean {
  return (
    error instanceof DesktopToolError &&
    (error.code === "declined" || error.code === "computer_authorization_expired")
  );
}
