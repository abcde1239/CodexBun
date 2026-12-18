import { DesktopToolError } from "../../../platform/toolContract.ts";
import { invalid } from "../errors.ts";
import { extractLimit } from "../extract.ts";
import {
  readDragPath,
  readViewportId,
  readViewportPoint,
  type ViewportPoint,
} from "../interaction.ts";
import { allowedKeys, record } from "../request.ts";

export const extensionActions = [
  "page_info",
  "list_tabs",
  "select_tab",
  "open_url",
  "workflow",
  "scroll",
  "hover",
  "select_option",
  "wait_for_element",
  "choose_file",
  "diagnostics",
  "capture_screenshot",
  "extract",
  "list_controls",
  "click",
  "click_at_xy",
  "drag",
  "move_path",
  "inspect_styles",
  "fill",
  "press_key",
] as const;
export const extensionTextLimit = 8192;
const extensionKeys = [
  "Enter",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Backspace",
  "Delete",
  "Tab",
] as const;
type ExtensionKey = (typeof extensionKeys)[number];
export type ExtensionInput =
  | { action: "click" | "hover" | "choose_file"; page_id: string; selector: string }
  | ({ action: "click_at_xy"; page_id: string; viewport_id: string } & ViewportPoint)
  | { action: "drag" | "move_path"; page_id: string; viewport_id: string; path: ViewportPoint[] }
  | { action: "open_url"; page_id: string; url: string }
  | { action: "scroll"; page_id: string; direction: "up" | "down" }
  | { action: "select_option"; page_id: string; selector: string; text: string }
  | { action: "fill"; page_id: string; selector: string; text: string }
  | { action: "press_key"; page_id: string; selector: string; key: ExtensionKey };
export type ExtensionReadStep =
  | { action: "extract"; offset: number; limit: number }
  | { action: "list_controls"; offset: number };
export type ExtensionRead = ExtensionReadStep & { page_id: string };
export const extensionBatchLimit = 6;
// Avoid attribute and pseudo selectors that could probe editable fields or private values.
const waitSelectorPattern =
  /^(?:[a-z][\w-]*)?(?:[.#][a-z_][\w-]*)+(?:(?: +| *> *)(?:[a-z][\w-]*)?(?:[.#][a-z_][\w-]*)+)*$/i;
const pageIdPattern = /^[a-f0-9]{32}$/;
export const extensionActionProperties = {
  query: {
    type: "string",
    minLength: 1,
    maxLength: 128,
    description: "Extension list_tabs: filter shared titles and origins.",
  },
  direction: { enum: ["up", "down"], description: "Extension scroll only; moves one viewport." },
  key: {
    type: "string",
    enum: extensionKeys,
    description: "Extension press_key only; dispatches one DOM key event sequence.",
  },
  page_id: {
    type: "string",
    pattern: pageIdPattern.source,
    description: "Extension only. Use the exact ID from page_info in this turn.",
  },
};

export type ExtensionBrowserAction =
  | { action: "page_info" }
  | { action: "list_tabs"; query?: string }
  | { action: "select_tab"; tab_id: string }
  | ExtensionRead
  | { action: "batch"; page_id: string; reads: ExtensionReadStep[] }
  | { action: "workflow"; operation: "define"; name: string; reads: ExtensionReadStep[] }
  | { action: "workflow"; operation: "run"; name: string; page_id: string }
  | { action: "workflow"; operation: "clear"; name: string }
  | { action: "diagnostics"; page_id: string }
  | { action: "inspect_styles"; page_id: string; selector: string }
  | { action: "capture_screenshot"; page_id: string }
  | { action: "wait_for_element"; page_id: string; selector: string; timeout_ms: number }
  | ExtensionInput;

export function isExtensionInput(action: ExtensionBrowserAction): action is ExtensionInput {
  return (
    action.action === "click" ||
    action.action === "click_at_xy" ||
    action.action === "drag" ||
    action.action === "move_path" ||
    action.action === "fill" ||
    action.action === "press_key" ||
    action.action === "hover" ||
    action.action === "choose_file" ||
    action.action === "scroll" ||
    action.action === "open_url" ||
    action.action === "select_option"
  );
}

function boundedInteger(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw invalid();
  return value;
}

function extractRange(offset: unknown, limit: unknown) {
  const start = offset === undefined ? 0 : offset;
  if (
    typeof start !== "number" ||
    !Number.isInteger(start) ||
    start < 0 ||
    start >= extensionTextLimit
  )
    throw new DesktopToolError("extension_extract_offset");
  const size = limit === undefined ? extractLimit : limit;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > extractLimit)
    throw new DesktopToolError("extension_extract_limit");
  return { offset: start, limit: size };
}

export function parseExtensionAction(input: unknown): ExtensionBrowserAction {
  if (!record(input)) throw invalid();
  if (input.action === "page_info" && allowedKeys(input, ["action"]))
    return { action: "page_info" };
  if (input.action === "list_tabs" && allowedKeys(input, ["action", "query"])) {
    if (input.query === undefined) return { action: "list_tabs" };
    if (
      typeof input.query !== "string" ||
      !input.query.trim() ||
      input.query.length > 128 ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(input.query)
    )
      throw invalid();
    return { action: "list_tabs", query: input.query.trim() };
  }
  if (
    input.action === "select_tab" &&
    allowedKeys(input, ["action", "tab_id"]) &&
    typeof input.tab_id === "string" &&
    pageIdPattern.test(input.tab_id)
  )
    return { action: "select_tab", tab_id: input.tab_id };
  const { action, page_id } = input;
  if (action === "workflow") {
    const { name, operation, steps } = input;
    if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name)) throw invalid();
    if (operation === "clear" && allowedKeys(input, ["action", "operation", "name"]))
      return { action, operation, name };
    if (
      operation === "run" &&
      allowedKeys(input, ["action", "operation", "name", "page_id"]) &&
      typeof page_id === "string" &&
      pageIdPattern.test(page_id)
    )
      return { action, operation, name, page_id };
    if (
      operation === "define" &&
      allowedKeys(input, ["action", "operation", "name", "steps"]) &&
      Array.isArray(steps) &&
      steps.length > 0 &&
      steps.length <= extensionBatchLimit
    ) {
      const reads = Array.from(steps, (step: unknown): ExtensionReadStep => {
        if (!record(step)) throw invalid();
        if (step.step === "list_controls" && allowedKeys(step, ["step", "offset"]))
          return {
            action: "list_controls",
            offset: boundedInteger(
              step.offset === undefined ? 0 : step.offset,
              0,
              Number.MAX_SAFE_INTEGER,
            ),
          };
        if (step.step === "extract" && allowedKeys(step, ["step", "offset", "limit"])) {
          const { offset, limit } = step;
          return {
            action: "extract",
            ...extractRange(offset, limit),
          };
        }
        throw invalid();
      });
      return { action, operation, name, reads };
    }
    throw invalid();
  }
  if (typeof page_id !== "string" || !pageIdPattern.test(page_id)) throw invalid();
  if (
    action === "click_at_xy" &&
    allowedKeys(input, ["action", "page_id", "viewport_id", "x", "y"])
  )
    return {
      action,
      page_id,
      viewport_id: readViewportId(input.viewport_id),
      ...readViewportPoint(input),
    };
  if (
    (action === "drag" || action === "move_path") &&
    allowedKeys(input, ["action", "page_id", "viewport_id", "path"])
  )
    return {
      action,
      page_id,
      viewport_id: readViewportId(input.viewport_id),
      path: readDragPath(input.path, action === "move_path" ? 1 : 2),
    };
  if (action === "open_url" && allowedKeys(input, ["action", "page_id", "url"])) {
    if (
      typeof input.url !== "string" ||
      input.url.length > 2048 ||
      !/^https?:\/\/[^/\\]/.test(input.url) ||
      /[\s\\\p{Cc}\p{Cf}\p{Cs}]/u.test(input.url)
    )
      throw invalid();
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      throw invalid();
    }
    if (url.username || url.password || url.href.length > 2048) throw invalid();
    return { action, page_id, url: url.href };
  }
  if (action === "extract" && allowedKeys(input, ["action", "page_id", "offset", "limit"])) {
    return {
      action,
      page_id,
      ...extractRange(input.offset, input.limit),
    };
  }
  if (action === "list_controls" && allowedKeys(input, ["action", "page_id", "offset"]))
    return {
      action,
      page_id,
      offset: boundedInteger(
        input.offset === undefined ? 0 : input.offset,
        0,
        Number.MAX_SAFE_INTEGER,
      ),
    };
  if (
    (action === "diagnostics" || action === "capture_screenshot") &&
    allowedKeys(input, ["action", "page_id"])
  )
    return { action, page_id };
  if (
    action === "scroll" &&
    allowedKeys(input, ["action", "page_id", "direction"]) &&
    (input.direction === "up" || input.direction === "down")
  )
    return { action, page_id, direction: input.direction };
  if (
    action === "click" ||
    action === "inspect_styles" ||
    action === "fill" ||
    action === "press_key" ||
    action === "hover" ||
    action === "choose_file" ||
    action === "select_option" ||
    action === "wait_for_element"
  ) {
    const { selector } = input;
    if (typeof selector !== "string" || !selector.trim() || selector.length > 256) throw invalid();
    const fields = ["action", "page_id", "selector"];
    if (
      (action === "click" ||
        action === "hover" ||
        action === "choose_file" ||
        action === "inspect_styles") &&
      allowedKeys(input, fields)
    )
      return { action, page_id, selector };
    if (
      action === "wait_for_element" &&
      allowedKeys(input, [...fields, "timeout_ms"]) &&
      waitSelectorPattern.test(selector)
    )
      return {
        action,
        page_id,
        selector,
        timeout_ms: boundedInteger(
          input.timeout_ms === undefined ? 2000 : input.timeout_ms,
          1,
          10000,
        ),
      };
    if (action === "select_option" && allowedKeys(input, [...fields, "text"])) {
      const { text } = input;
      if (
        typeof text !== "string" ||
        !text ||
        text !== text.trim() ||
        text.length > 128 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)
      )
        throw invalid();
      return { action, page_id, selector, text };
    }
    if (action === "fill" && allowedKeys(input, [...fields, "text"])) {
      const { text } = input;
      if (
        typeof text !== "string" ||
        text.length > 1000 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text)
      )
        throw invalid();
      return { action, page_id, selector, text };
    }
    if (action === "press_key" && allowedKeys(input, [...fields, "key"])) {
      const key = extensionKeys.find((candidate) => candidate === input.key);
      if (key === undefined) throw invalid();
      return { action, page_id, selector, key };
    }
  }
  throw invalid();
}
