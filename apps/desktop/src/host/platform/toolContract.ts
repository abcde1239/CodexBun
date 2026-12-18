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
  computer_stopped:
    "Computer operation stopped. Delivery may be uncertain. Do not replay it or switch tools. Tell the user what remains unverified.",
  extension_viewport_changed:
    "No current screenshot matches this viewport. Request fresh page_info and an authorized screenshot of the same tab before coordinate input. No input was dispatched.",
  extension_capture_not_allowed:
    "No approved screenshot is ready for this tab. The user can capture one in the CodexBun Chrome popup. Do not switch tools or tabs to obtain the image.",
  computer_screenshot_unavailable:
    "The selected window could not provide a screenshot. This screenshot was not sent. Do not replay the capture or switch tools. Tell the user what could not be verified.",
  computer_screenshot_window_unverified:
    "The screenshot safety check could not verify this window or its controls. This screenshot was not sent. Do not replay the capture or switch tools. Tell the user the selected window could not be captured safely.",
  computer_screenshot_window_not_visible:
    "The selected window was covered or not fully visible on a single display. This screenshot was not sent. Do not replay the capture or switch tools. Tell the user they can move or uncover the window before starting a new request.",
  computer_screenshot_window_render:
    "The selected window did not render a complete screenshot. This screenshot was not sent. Do not replay the capture or switch tools. Tell the user the window could not be captured.",
  computer_screenshot_window_changed:
    "The selected window changed before the screenshot could be sent. This screenshot was not sent. Do not replay the capture or switch tools. Tell the user the window changed before its image could be sent.",
  computer_screenshot_invalid:
    "The captured image did not pass validation. This screenshot was not sent. Do not replay the capture or switch tools. Tell the user the image could not be verified.",
  computer_stopped_before_action:
    "The agent chose to stop before launching an app or sending any UI input. Do not retry automatically or switch tools. Tell the user what blocked the task and explain any manual step needed to continue.",
  codex_project_required:
    "Link this project to Codex first in Settings → Projects (import or export). Then retry the selected chat.",
  invalid_arguments:
    "Desktop tool arguments are invalid. Ask for the required project or chat details.",
  daily_chrome_profile_unavailable:
    "The ordinary Chrome profile selected in Settings is unavailable. Chrome was not launched. Ask the user to check Settings → Browser before trying again.",
  daily_chrome_profile_changed:
    "The ordinary Chrome profile changed after the launch was prepared. Chrome was not launched. Do not switch profiles or retry automatically; tell the user what changed.",
  daily_chrome_picker_profile_conflict:
    "Settings already select an ordinary Chrome profile. Omit profileSide and profileIndex unless Settings use Chrome’s normal startup and this turn has verified a picker.",
  invalid_theme:
    "Invalid theme parameters. Use the theme_create schema; transparency is an integer from 0 (opaque) to 100 (clear).",
  theme_image_required:
    "No readable image at this index. Ask the user to attach a visible PNG or JPEG in this chat.",
  theme_required: "This chat has no generated theme yet. Use create with a chat image first.",
  project_not_found:
    "The project is not registered or accessible. Ask for an exact registered project path.",
  thread_not_found: "The chat is not available in the specified project. Ask which chat to use.",
  busy: "The target is busy. Ask the user to wait for it to become idle.",
  confirmation_required: "The desktop window could not obtain the required confirmation.",
  declined: computerStepReceipts.declined,
  computer_authorization_expired: computerStepReceipts.authorizationExpired,
  computer_interrupted: computerStepReceipts.interrupted,
  extension_share_lost:
    "The verified Chrome extension share ended or changed. Ask the user to share the intended tab again and start a new turn. Do not replay input or switch profiles, routes, or tabs.",
  changed: "The target changed. Refresh its state before asking the user to confirm again.",
  not_allowed: "The desktop tool is not allowed to act on this target.",
  extension_extract_limit:
    "Browser extract limit must be an integer from 1 to 2000. Omit it to use 2000.",
  extension_extract_offset:
    "Browser extract offset must be an integer from 0 to 8191. Omit it to start at 0, or use the previous extract result’s next_offset when it is not null.",
  web_extract_target:
    "Web extraction requires a public HTTP(S) address without credentials or a custom port.",
  web_extract_unavailable:
    "The public page did not return readable static text within the allowed limits.",
  unavailable: "Desktop tool unavailable.",
} as const;

export type DesktopToolErrorCode = keyof typeof desktopToolErrors;

export function desktopToolErrorMessage(code: DesktopToolErrorCode) {
  return Object.hasOwn(desktopToolErrors, code) ? desktopToolErrors[code] : undefined;
}

export class DesktopToolError extends Error {
  readonly code: DesktopToolErrorCode;

  constructor(code: DesktopToolErrorCode) {
    super(desktopToolErrorMessage(code) ?? desktopToolErrors.unavailable);
    this.name = "DesktopToolError";
    this.code = code;
  }
}

// Both outcomes are terminal authorization blocks, not fallback opportunities.
export function isComputerAuthorizationBlocked(error: unknown): boolean {
  return (
    error instanceof DesktopToolError &&
    (error.code === "declined" || error.code === "computer_authorization_expired")
  );
}
