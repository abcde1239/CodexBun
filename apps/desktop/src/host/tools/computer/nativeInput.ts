import { type GestureStroke, planGesture } from "./gesture/path.ts";
import {
  type WindowIdentity,
  chromeExecutable,
  nativeIds,
  type BoundWindow,
  type Point,
  number,
  type NativeApprovalBinding,
  idMatches,
  incompleteAx,
  nativeElements,
  clean,
} from "./nativeObservation.ts";
import { type DailyVisualLookup } from "../browser/router.ts";
import { isNativeAppName } from "./nativeLaunch.ts";

const keyAlias: Record<string, string> = {
  command: "cmd",
  control: "ctrl",
  option: "alt",
  windows: "win",
  super: "win",
  meta: "win",
  enter: "return",
  esc: "escape",
  "⌘": "cmd",
  "⌥": "alt",
  "⌃": "ctrl",
  "⇧": "shift",
};
const normalizeKey = (key: string) => (Object.hasOwn(keyAlias, key) ? keyAlias[key] : key);
const blockedKeys = [
  "ctrl+alt+delete",
  "ctrl+shift+escape",
  "cmd+option+escape",
  "cmd+alt+escape",
  "win+l",
  "win+d",
  "win+r",
  "win+x",
];
const blockedText =
  /\brm\s+-[a-z]*r[a-z]*f|\b(?:format|diskpart|shutdown)\s+|\bRemove-Item\b.+-Recurse|\bmkfs(?:\.|\s)|:\(\)\s*\{/i;

export type NativeDispatch = {
  tool: string;
  args: Record<string, unknown>;
  gesture?: GestureStroke[];
};
type InputPlan = NativeDispatch | { code: string; error: string };
export const invalid = (error: string, code = "invalid_arguments") => ({ code, error });
export function offScreenRecovery(
  window: WindowIdentity | undefined,
  delivery: unknown,
  dailyLookup?: DailyVisualLookup,
) {
  if (
    window?.is_on_screen !== false ||
    delivery === "background" ||
    dailyLookup?.(window) ||
    chromeExecutable(window.app_name) ||
    !isNativeAppName(window.app_name)
  )
    return;
  const target = { app: window.app_name, ...nativeIds(window) };
  return {
    guidance:
      "The window is off screen. If the user permits foreground, use focus_app through normal approval, recheck this exact window is on screen, then capture it again. Do not relaunch.",
    recovery: {
      action: "focus_app",
      ...target,
      raise_window: true,
      requires_foreground_permission: true,
      verify_after: { action: "list_windows", ...target },
    },
  };
}
export function staleAddressRecovery(
  code: string,
  window: WindowIdentity | undefined,
  delivery: unknown,
  mode: unknown,
) {
  if (code !== "stale_element" && code !== "stale_frame") return;
  return {
    dispatched: false,
    committed: "not_committed",
    recovery: {
      action: "capture",
      mode: code === "stale_element" && mode === "ax" ? "ax" : "som",
      ...(window && nativeIds(window)),
      ...(delivery === "background" && { delivery_mode: "background" }),
    },
  };
}
function pixel(window: BoundWindow, value: unknown): Point | undefined {
  const frame = window.pixelFrame;
  if (!frame || !Array.isArray(value) || value.length !== 2) return;
  const x = number(value[0]),
    y = number(value[1]);
  if (x !== undefined && y !== undefined && x >= 0 && y >= 0 && x < frame.width && y < frame.height)
    return [x, y];
}
export const selectionReadbackFirstMs = 60;
export const selectionReadbackRetryMs = 320;
export const selectionRetryStartDeadlineMs = 800;
export const selectionRetryTimeoutMs = 650;
export function pendingSelectionKey(
  args: Record<string, unknown>,
  window: BoundWindow,
  approved: NativeApprovalBinding | undefined,
) {
  if (
    args.action !== "click" ||
    args.mode !== "ax" ||
    (args.delivery_mode !== undefined && args.delivery_mode !== "background") ||
    (args.button !== undefined && args.button !== "left") ||
    (Array.isArray(args.modifiers) && args.modifiers.length > 0) ||
    !window.completeAx ||
    window.dailyObserved ||
    approved?.daily ||
    !window.captureContextId ||
    window.captureContextId !== approved?.target.contextId ||
    !window.instance ||
    window.instance !== approved.target.id ||
    !idMatches(window, approved.pin)
  )
    return;
  const controls = [...window.elements.values()];
  const matching =
    typeof args.element === "number"
      ? [window.elements.get(args.element)]
      : (() => {
          const point = pixel(window, args.coordinate);
          if (!point) return [];
          const [x, y] = point;
          return controls.filter(
            ({ frame, axState }) =>
              frame &&
              typeof axState.selected === "boolean" &&
              x >= frame.x &&
              x < frame.x + frame.width &&
              y >= frame.y &&
              y < frame.y + frame.height,
          );
        })();
  const control = matching[0];
  return matching.length === 1 &&
    control?.axState.selected === false &&
    control.comparisonKey &&
    controls.filter(({ comparisonKey }) => comparisonKey === control.comparisonKey).length === 1
    ? control.comparisonKey
    : undefined;
}
export function pendingSelectionControl(state: Record<string, unknown>, key: string) {
  if (!Array.isArray(state.elements) || incompleteAx(state, state.elements)) return;
  const controls = nativeElements(state);
  if (controls.size !== state.elements.length) return;
  const matching = [...controls.values()].filter(({ comparisonKey }) => comparisonKey === key);
  return matching.length === 1 && matching[0]?.axState.selected === false ? matching[0] : undefined;
}
// The pinned Windows driver can route a drag through global input. Only the separate
// verified window-local capability can deliver a background drag.
const backgroundDragUnavailable = () =>
  invalid(
    "The host could not establish a safe background route for this drag. No input was dispatched.",
    "background_unavailable",
  );
export const isDrag = (action: unknown) => action === "drag" || action === "drag_path";
export const canReadAfterInput = (
  action: unknown,
  mode: unknown,
  receipt: { verdict: { status: string }; do_not_replay?: boolean },
) =>
  (mode === "ax" && (receipt.verdict.status === "unverified" || receipt.do_not_replay === true)) ||
  (isDrag(action) && receipt.verdict.status === "unverified");

function unsupportedGesture(args: Record<string, unknown>) {
  return args.delivery_mode === "foreground"
    ? invalid("This gesture requires the left button with no modifiers.", "drag_path_unsupported")
    : backgroundDragUnavailable();
}

export function planInput(
  window: BoundWindow,
  args: Record<string, unknown>,
  supportsGesture: boolean,
): InputPlan {
  const target = nativeIds(window);
  const coordinate = pixel(window, args.coordinate);
  const element = typeof args.element === "number" ? window.elements.get(args.element) : undefined;
  if (args.element !== undefined && !element)
    return invalid("Capture this window again to obtain fresh element indexes.", "stale_element");
  const addressing = element
    ? {
        element_token: element.token,
        ...(window.revision !== undefined && { ui_tree_revision: window.revision }),
      }
    : coordinate
      ? {
          x: coordinate[0],
          y: coordinate[1],
          ...(window.capture && { capture_id: window.capture }),
        }
      : {};
  if (args.coordinate && !element && !coordinate)
    return invalid(
      "Capture a fresh screenshot of this window before using coordinates.",
      "stale_frame",
    );
  const delivery = { delivery_mode: args.delivery_mode ?? "background" };
  const penCompatible =
    (args.button === undefined || args.button === "left") &&
    (!Array.isArray(args.modifiers) || args.modifiers.length === 0);
  const modifiers = Array.isArray(args.modifiers)
    ? { modifier: args.modifiers.map(normalizeKey) }
    : {};
  if (isDrag(args.action) && (!window.geometry || window.dailyObserved))
    return invalid(
      "Drag needs a fresh native window screenshot with verified geometry.",
      "stale_frame",
    );
  switch (args.action) {
    case "right_click":
    case "middle_click":
    case "double_click":
    case "click": {
      if (!element && !coordinate)
        return invalid("A click requires an element or a capture coordinate.");
      const button =
        args.action === "right_click"
          ? "right"
          : args.action === "middle_click"
            ? "middle"
            : (args.button ?? "left");
      return {
        tool: "click",
        args: {
          ...target,
          ...addressing,
          ...delivery,
          ...modifiers,
          button,
          count: args.action === "double_click" ? 2 : 1,
        },
      };
    }
    case "drag_path": {
      const paths = (args.paths ?? [args.path]) as unknown[][];
      if (paths.some((path) => path.some((point) => !pixel(window, point))))
        return invalid("Every drag point must be in the current window screenshot.", "stale_frame");
      const gesture = planGesture(args);
      if (!gesture) return invalid("The drag path is invalid.");
      if (!penCompatible) return unsupportedGesture(args);
      if (!supportsGesture || !window.pointerGeometry)
        return args.delivery_mode === "foreground"
          ? invalid("The capture does not establish a safe gesture route.", "drag_path_unsupported")
          : backgroundDragUnavailable();
      return { tool: "drag", args: { ...target, ...delivery }, gesture };
    }
    case "drag": {
      function endpoint(element: unknown, coordinate: unknown): Point | undefined {
        if (typeof element !== "number") return pixel(window, coordinate);
        const frame = window.pixelFrame ? window.elements.get(element)?.frame : undefined;
        if (frame)
          return pixel(window, [
            Math.round(frame.x + frame.width / 2),
            Math.round(frame.y + frame.height / 2),
          ]);
      }
      const from = endpoint(args.from_element, args.from_coordinate),
        to = endpoint(args.to_element, args.to_coordinate);
      if (!from || !to)
        return invalid(
          "A drag requires both endpoints on the current window screenshot.",
          "stale_frame",
        );
      if (args.delivery_mode !== "foreground") {
        if (
          !supportsGesture ||
          !window.pointerGeometry ||
          !penCompatible ||
          args.from_element !== undefined ||
          args.to_element !== undefined
        )
          return backgroundDragUnavailable();
        const gesture = planGesture({ path: [from, to], duration_ms: args.duration_ms });
        if (!gesture) return invalid("A coordinate drag requires distinct endpoints.");
        return { tool: "drag", args: { ...target, ...delivery }, gesture };
      }
      return {
        tool: "drag",
        args: {
          ...target,
          delivery_mode: "foreground",
          ...modifiers,
          button: args.button ?? "left",
          from_x: from[0],
          from_y: from[1],
          to_x: to[0],
          to_y: to[1],
          ...(args.duration_ms !== undefined && { duration_ms: args.duration_ms }),
        },
      };
    }
    case "scroll":
      if (!args.direction) return invalid("A scroll direction is required.");
      return {
        tool: "scroll",
        args: {
          ...target,
          ...addressing,
          ...delivery,
          direction: args.direction,
          amount: Math.min(50, number(args.amount) ?? 3),
        },
      };
    case "set_value":
      if (typeof args.value !== "string" || !element)
        return invalid("An element and value are required.");
      return {
        tool: "set_value",
        args: { ...target, ...addressing, ...delivery, value: args.value },
      };
    case "type":
      if (typeof args.text !== "string" || !args.text.length) return invalid("Text is required.");
      if (blockedText.test(args.text))
        return invalid("This text contains a blocked system command pattern.", "blocked_input");
      return { tool: "type_text", args: { ...target, ...delivery, text: args.text } };
    case "key": {
      const keys =
        typeof args.keys === "string"
          ? args.keys.split("+").map((key) => normalizeKey(clean(key)))
          : [];
      if (!keys.length || keys.some((key) => !key))
        return invalid("A key or key combination is required.");
      if (blockedKeys.some((blocked) => blocked.split("+").every((key) => keys.includes(key))))
        return invalid("This system key combination is blocked.", "blocked_input");
      return keys.length > 1
        ? { tool: "hotkey", args: { ...target, ...delivery, keys } }
        : { tool: "press_key", args: { ...target, ...delivery, key: keys[0] } };
    }
    default:
      return invalid("Unknown native input action.");
  }
}
