import { DesktopToolError } from "../../platform/toolContract.ts";
import type { ComputerTarget } from "../../platform/computer/target.ts";
import type { ComputerActionGuard } from "../computer/windowRequest.ts";
import {
  parseUserBrowserAction,
  userBrowserActionNames,
  userBrowserActionProperties,
  type DailyBrowserRequest,
  type DailyWindowId,
} from "./userProfile/protocol.ts";
import { allowedKeys, record } from "./request.ts";
import { extractLimit, extractTextEnd } from "./extract.ts";
import {
  readDragPath,
  readViewportId,
  readViewportPoint,
  viewportProperties,
  type ViewportPoint,
} from "./interaction.ts";
import { invalid, notAllowed } from "./errors.ts";
import {
  extensionActionProperties,
  extensionActions,
  parseExtensionAction,
  extensionBatchLimit,
  type ExtensionBrowserAction,
} from "./extension/protocol.ts";

import { parseWorkflowAction, workflowProperties, type WorkflowAction } from "./workflow.ts";

const actionNames = [
  "new_tab",
  "goto_url",
  "page_info",
  "extract",
  "dialog_info",
  "handle_dialog",
  "handoff",
  "wait_for_load",
  "wait_for_element",
  "click",
  "fill_input",
  "click_at_xy",
  "drag",
  "move_path",
  "inspect_styles",
  "diagnostics",
  "capture_screenshot",
  "list_tabs",
  "select_tab",
  "js",
  "workflow",
] as const;
const maxActions = 12;
const defaultElementTimeout = 3_000;
const maxElementTimeout = 10_000;

export type ActionName = (typeof actionNames)[number];
type CurrentTabAction = (
  | { action: "goto_url"; url: string }
  | { action: "page_info" | "wait_for_load" | "capture_screenshot" | "dialog_info" }
  | { action: "extract"; offset: number; limit: number }
  | { action: "click"; selector: string }
  | { action: "fill_input"; selector: string; text: string }
  | ({ action: "click_at_xy"; viewport_id?: string } & ViewportPoint)
  | { action: "drag" | "move_path"; viewport_id: string; path: ViewportPoint[] }
  | { action: "inspect_styles"; selector: string }
  | { action: "diagnostics" }
  | { action: "js"; expression: string }
) & { tab_id?: string };

export type BrowserAction =
  | CurrentTabAction
  | WorkflowAction
  | { action: "new_tab"; url: string }
  | { action: "list_tabs" }
  | { action: "select_tab" | "handoff"; tab_id: string }
  | { action: "wait_for_element"; tab_id?: string; selector: string; timeout_ms: number }
  | { action: "handle_dialog"; dialog_id: string; tab_id: string; accept: boolean; text?: string };

export function assertedCurrentTab(entry: BrowserAction) {
  if (entry.action === "select_tab" || entry.action === "handle_dialog") return;
  return "tab_id" in entry ? entry.tab_id : undefined;
}

type Settings = { profile: "fresh" | "saved"; headed: boolean; session: string };
export type ActionTarget = {
  target: ComputerTarget;
  revalidate: () => Promise<void>;
  oneShot?: true;
};
export type ConfirmBrowserHandoff = (signal: AbortSignal) => Promise<boolean>;

export type BrowserApprovals = {
  markDispatched?: () => void;
  releaseDispatchTracking?: () => void;
  confirmHandoff?: ConfirmBrowserHandoff;
  launch: (
    settings: Settings,
    actions: readonly BrowserAction[],
    origin: string | undefined,
    signal: AbortSignal,
  ) => Promise<void | ComputerActionGuard>;
  action: (
    settings: Settings,
    actions: readonly BrowserAction[],
    binding: ActionTarget | undefined,
    signal: AbortSignal,
  ) => Promise<void | ComputerActionGuard>;
};

export const browserDefinition = {
  description:
    "Choose fresh (default, no data), saved (CodexBun data, only on request), or user (local Chrome). Never switch profiles or routes after refusal, failure, or uncertainty. " +
    "Shared Chrome: profile=user, target=extension. Start with page_info. Batch only extract/list_controls for one page_id. Use list_tabs/select_tab for shared tabs. New tabs need sharing. Paginate with next_offset. Use observed selectors. Screenshot needs popup capture. Click_at_xy, drag and move_path use its viewport ID and CSS pixels. Diagnostics and inspect_styles return limited summaries. Reobserve after input. " +
    "Daily Chrome: profile=user; omit target/session/headed. Discover without IDs lists windows; with multiple, recheck the intended pid and window_id with discover. Page_info reads a verified pair without navigating. One action or goto_url then page_info on that pair; unconfirmed navigation skips the read. HTTPS (max 500 chars). Capture_screenshot alone after verification. Shared_metadata reads the legacy tab's origin/title. Launch uses Settings or a verified picker profileIndex/profileSide. Chrome sign-in doesn't prove site sign-in. Native input: computer_use. " +
    "Fresh or saved: no page selected initially. headed=true shows Chrome. Keep profile/visibility. HTTP(S) or about:blank. If a tab closes, list_tabs and select_tab alone with the exact ID. Extract skips forms; paginate only on an unchanged page. One screenshot per batch. Batch navigation with same-page waits and reads. Clicks, fill_input and js run alone. Click confirms dispatch; verify effects separately. Resolve dialogs first. " +
    "Wait_for_element requires a CSS selector and exact tab_id unless after leading navigation. It waits for one visible enabled match. Run dialog_info and handle_dialog alone; handling needs exact IDs, accept and text for an accepted prompt. Run read-only workflow alone on a verified fresh or saved tab. Only the user types secrets. Run handoff alone with exact tab_id in a headed session without prior js. Observe after handback. Never replay interrupted input.",
  inputSchema: {
    type: "object",
    properties: {
      session: {
        type: "string",
        pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$",
        description: "Fresh or saved only. Reuse a session to keep its tabs.",
      },
      headed: { type: "boolean", description: "Fresh or saved only. Show the window when true." },
      profile: {
        type: "string",
        enum: ["fresh", "saved", "user"],
        description:
          "fresh: no existing data (default); saved: CodexBun's own saved data; user: the user's ordinary Chrome data.",
      },
      target: {
        type: "string",
        enum: ["extension"],
        description: "With profile=user, address only tabs explicitly shared with the extension.",
      },
      actions: {
        type: "array",
        minItems: 1,
        maxItems: maxActions,
        items: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: [...new Set([...actionNames, ...userBrowserActionNames, ...extensionActions])],
            },
            ...userBrowserActionProperties,
            ...extensionActionProperties,
            ...workflowProperties,
            url: { type: "string", maxLength: 2048 },
            selector: {
              type: "string",
              maxLength: 512,
              description:
                "Extension wait_for_element: use classes or IDs, not attribute or pseudo selectors.",
            },
            timeout_ms: {
              type: "integer",
              minimum: 1,
              maximum: maxElementTimeout,
              default: defaultElementTimeout,
            },
            offset: {
              type: "integer",
              minimum: 0,
              description:
                "extract: text offset; extension list_controls: use its returned next_offset.",
              default: 0,
            },
            limit: { type: "integer", minimum: 1, maximum: extractLimit, default: extractLimit },
            text: {
              type: "string",
              maxLength: 4000,
              description:
                "Extension select_option: exact visible option label. choose_file accepts no text or file path.",
            },
            ...viewportProperties,
            tab_id: { type: "string", pattern: "^[a-fA-F0-9]{32}$" },
            dialog_id: { type: "string", maxLength: 36 },
            accept: { type: "boolean" },
            expression: {
              type: "string",
              maxLength: 4000,
              description:
                "Managed browser js only. globalThis state can be reused on the same selected document in this turn, isolated from the page and fixed workflows. Recreate state after selecting another tab, navigation, a dialog, or script failure.",
            },
          },
          required: ["action"],
          additionalProperties: false,
        },
      },
    },
    required: ["actions"],
    additionalProperties: false,
  },
};

export const isDialogAction = ({ action }: BrowserAction) =>
  action === "dialog_info" || action === "handle_dialog";
export const isPointerInput = ({ action }: BrowserAction) =>
  action === "click" || action === "click_at_xy" || action === "drag" || action === "move_path";
export const isPageObservation = ({ action }: BrowserAction) =>
  action === "page_info" ||
  action === "diagnostics" ||
  action === "inspect_styles" ||
  action === "extract" ||
  action === "capture_screenshot" ||
  action === "wait_for_load" ||
  action === "wait_for_element";

function boundedString(value: unknown, max: number, empty = false) {
  if (typeof value !== "string" || value.length > max || (!empty && !value.trim())) throw invalid();
  return value;
}

export function isPageUrl(input: string) {
  if (input === "about:blank") return true;
  try {
    const url = new URL(input);
    return (
      (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
    );
  } catch {
    return false;
  }
}

export function pageOrigin(input: string) {
  return input === "about:blank" ? input : new URL(requirePageUrl(input)).origin;
}

export function requirePageUrl(input: string) {
  if (!isPageUrl(input)) throw notAllowed();
  return input;
}

function boundedInteger(input: unknown, min: number, max: number) {
  if (typeof input !== "number" || !Number.isInteger(input) || input < min || input > max)
    throw invalid();
  return input;
}

function tabId(input: unknown) {
  const id = boundedString(input, 64);
  if (!/^[a-f0-9]{32}$/i.test(id)) throw invalid();
  return id;
}

function parseAction(input: unknown): BrowserAction {
  if (!record(input)) throw invalid();
  const action = input.action as ActionName;
  const only = (...names: string[]) => {
    if (!allowedKeys(input, ["action", ...names])) throw invalid();
  };
  const assertion = (...fields: string[]) => {
    only("tab_id", ...fields);
    return input.tab_id === undefined ? {} : { tab_id: tabId(input.tab_id) };
  };
  switch (action) {
    case "workflow":
      return parseWorkflowAction(
        input,
        input.tab_id === undefined ? undefined : tabId(input.tab_id),
      );
    case "new_tab":
      only("url");
      return { action, url: requirePageUrl(boundedString(input.url, 2048)) };
    case "goto_url":
      return { action, ...assertion("url"), url: requirePageUrl(boundedString(input.url, 2048)) };
    case "click":
      return { action, ...assertion("selector"), selector: boundedString(input.selector, 512) };
    case "fill_input":
      return {
        action,
        ...assertion("selector", "text"),
        selector: boundedString(input.selector, 512),
        text: boundedString(input.text, 4000, true),
      };
    case "click_at_xy":
      return {
        action,
        ...assertion("x", "y", "viewport_id"),
        ...(input.viewport_id !== undefined && { viewport_id: readViewportId(input.viewport_id) }),
        ...readViewportPoint(input),
      };
    case "drag":
    case "move_path":
      return {
        action,
        ...assertion("viewport_id", "path"),
        viewport_id: readViewportId(input.viewport_id),
        path: readDragPath(input.path, action === "move_path" ? 1 : 2),
      };
    case "inspect_styles":
      return { action, ...assertion("selector"), selector: boundedString(input.selector, 512) };
    case "diagnostics":
      return { action, ...assertion() };
    case "wait_for_element":
      return {
        action,
        ...assertion("selector", "timeout_ms"),
        selector: boundedString(input.selector, 512),
        timeout_ms: boundedInteger(
          input.timeout_ms === undefined ? defaultElementTimeout : input.timeout_ms,
          1,
          maxElementTimeout,
        ),
      };
    case "select_tab":
    case "handoff":
      only("tab_id");
      return { action, tab_id: tabId(input.tab_id) };
    case "handle_dialog": {
      only("dialog_id", "tab_id", "accept", "text");
      const id = boundedString(input.dialog_id, 36);
      if (
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
        typeof input.accept !== "boolean" ||
        (!input.accept && input.text !== undefined)
      )
        throw invalid();
      return {
        action,
        dialog_id: id,
        tab_id: tabId(input.tab_id),
        accept: input.accept,
        ...(input.text !== undefined ? { text: boundedString(input.text, 1000, true) } : {}),
      };
    }
    case "js":
      return {
        action,
        ...assertion("expression"),
        expression: boundedString(input.expression, 4000),
      };
    case "extract":
      return {
        action,
        ...assertion("offset", "limit"),
        offset: boundedInteger(
          input.offset === undefined ? 0 : input.offset,
          0,
          extractTextEnd - 1,
        ),
        limit: boundedInteger(
          input.limit === undefined ? extractLimit : input.limit,
          1,
          extractLimit,
        ),
      };
    case "page_info":
    case "wait_for_load":
    case "capture_screenshot":
    case "dialog_info":
      return { action, ...assertion() };
    case "list_tabs":
      only();
      return { action };
    default:
      throw invalid();
  }
}

function actionBatch(input: unknown, max: number) {
  if (!Array.isArray(input) || input.length < 1 || input.length > max) throw invalid();
  return input as readonly unknown[];
}

export function parseBrowserArguments(args: Record<string, unknown>) {
  if (!allowedKeys(args, ["session", "headed", "profile", "actions"])) throw invalid();
  const { session = "default", headed, profile } = args;
  if (
    typeof session !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(session) ||
    (headed !== undefined && typeof headed !== "boolean") ||
    (profile !== undefined && profile !== "fresh" && profile !== "saved")
  )
    throw invalid();
  const batch = actionBatch(args.actions, maxActions).map(parseAction);
  if (batch.filter((entry) => entry.action === "capture_screenshot").length > 1) throw invalid();
  if (
    batch.length > 1 &&
    batch.some(
      (entry) =>
        isDialogAction(entry) ||
        isPointerInput(entry) ||
        entry.action === "fill_input" ||
        entry.action === "js" ||
        entry.action === "handoff" ||
        entry.action === "workflow",
    )
  )
    throw invalid();
  if (batch.some((entry) => entry.action === "wait_for_element")) {
    const first = batch[0]!;
    const navigates = first.action === "new_tab" || first.action === "goto_url";
    const observations = navigates ? batch.slice(1) : batch;
    if (
      !observations.every(isPageObservation) ||
      (!navigates &&
        observations.some((entry) => entry.action === "wait_for_element" && !entry.tab_id))
    )
      throw invalid();
  }
  return { session, headed, profile, actions: batch } as const;
}

export type DedicatedBrowserRequest = ReturnType<typeof parseBrowserArguments>;

export type BrowserRequest =
  | { kind: "dedicated"; request: DedicatedBrowserRequest }
  | { kind: "user"; action: DailyBrowserRequest }
  | { kind: "extension"; action: ExtensionBrowserAction }
  | ({ kind: "user_capture" } & DailyWindowId);

export function parseBrowserToolArguments(args: Record<string, unknown>): BrowserRequest {
  if (args.target === "extension") {
    if (args.profile !== "user")
      throw new DesktopToolError("invalid_arguments", "extension_browser_binding");
    if (!allowedKeys(args, ["profile", "target", "actions"])) throw invalid();
    const actions = actionBatch(args.actions, extensionBatchLimit).map(parseExtensionAction);
    const [first] = actions;
    if (actions.length === 1) return { kind: "extension", action: first };
    if (first.action !== "extract" && first.action !== "list_controls") throw invalid();
    const { page_id } = first;
    const reads = actions.map((action) => {
      if (
        (action.action !== "extract" && action.action !== "list_controls") ||
        action.page_id !== page_id
      )
        throw invalid();
      return action.action === "list_controls"
        ? { action: action.action, offset: action.offset }
        : { action: action.action, offset: action.offset, limit: action.limit };
    });
    return { kind: "extension", action: { action: "batch", page_id, reads } };
  }
  // A page-bound read is not a dedicated or daily Chrome request. Never infer its route.
  if (
    Array.isArray(args.actions) &&
    args.actions.length <= maxActions &&
    args.actions.some(
      (action: unknown) =>
        record(action) &&
        (action.action === "extract" || action.action === "list_controls") &&
        Object.hasOwn(action, "page_id"),
    )
  )
    throw new DesktopToolError("invalid_arguments", "extension_browser_binding");
  if (args.profile === "user") {
    if (!allowedKeys(args, ["profile", "actions"])) throw invalid();
    const batch = actionBatch(args.actions, 2);
    const [first, second] = batch;
    if (batch.length === 1 && record(first) && first.action === "capture_screenshot") {
      const target = parseUserBrowserAction({ ...first, action: "page_info" });
      if (target.action !== "page_info") throw invalid();
      return { kind: "user_capture", pid: target.pid, window_id: target.window_id };
    }
    const action = parseUserBrowserAction(first);
    if (batch.length === 1) return { kind: "user", action };
    const read = parseUserBrowserAction(second);
    if (
      action.action !== "open_url" ||
      read.action !== "page_info" ||
      read.pid !== action.pid ||
      read.window_id !== action.window_id
    )
      throw invalid();
    return { kind: "user", action: { ...action, page_info: true } };
  }
  return { kind: "dedicated", request: parseBrowserArguments(args) };
}
