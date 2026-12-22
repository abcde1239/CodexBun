import { DesktopToolError, type DesktopToolSpec } from "../../platform/toolContract.ts";
import { isNativeAppName } from "./nativeLaunch.ts";
import { planGesture } from "./gesture/path.ts";

const actions = [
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
] as const;
const modes = ["som", "ax", "vision"] as const;
const deliveryModes = ["background", "foreground"] as const;
const buttons = ["left", "right", "middle"] as const;
const directions = ["up", "down", "left", "right"] as const;
const modifiers = [
  "cmd",
  "shift",
  "option",
  "alt",
  "ctrl",
  "fn",
  "win",
  "windows",
  "super",
  "meta",
] as const;
export const maxNativeSequenceSteps = 8;
const sequenceActions = [
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "scroll",
  "type",
  "key",
  "set_value",
  "drag",
  "drag_path",
  "wait_until",
] as const;
const selectorActions = [
  "click",
  "double_click",
  "right_click",
  "middle_click",
  "scroll",
  "set_value",
];
const choice = (values: readonly string[], description: string) => ({
  type: "string" as const,
  enum: values,
  description,
});
const integer = (description: string, minimum = 1, maximum = Number.MAX_SAFE_INTEGER) => ({
  type: "integer" as const,
  minimum,
  maximum,
  description,
});
const string = (description: string, maxLength = 16_384) => ({
  type: "string" as const,
  description,
  maxLength,
});
const boolean = (description: string) => ({ type: "boolean" as const, description });
const point = (description: string) => ({
  type: "array" as const,
  items: { type: "integer" },
  minItems: 2,
  maxItems: 2,
  description,
});

const selector = {
  type: "object" as const,
  additionalProperties: false,
  required: ["label"],
  properties: {
    label: string("Exact accessible label.", 240),
    role: string("Exact accessible role.", 70),
  },
};

// Keep the Hermes computer_use argument contract; the host authorizes each call before this bridge.
const baseProperties = {
  action: choice(actions, "The native desktop action."),
  mode: choice(
    modes,
    "Capture: som gives a numbered screenshot and accessibility data, ax returns accessibility text, and vision returns a plain screenshot. A window capture replaces the earlier observation. Use the advertised addressing methods. selected_controls is a compact index of published controls with known selection; it can be incomplete. Vision never carries element indexes. Default: som.",
  ),
  app: string(
    "App name for selection, listing, focus_app or launch_app. For focus_app, supply app using the observed app_name (for example, the process name), even when providing pid and window_id. Input and capture with no selectors use the currently bound window. list_windows only lists windows; it does not change the binding. To switch targets, capture the new window with its exact pid and window_id. Use both verified IDs from a recent capture for input bound to a verified browser page.",
    512,
  ),
  window_title: string(
    "Only list_windows: match the whole window caption, ignoring case. Use app for the application name. Omit window_title from capture and input; instead use both returned pid and window_id.",
    512,
  ),
  app_id: string(
    "Opaque candidate ID from list_apps or an ambiguous launch response. Only launch_app accepts app_id; use it after resolving which installed app is intended.",
    64,
  ),
  pid: integer(
    "Native process ID. Pair with window_id to capture a specific window or constrain input to that target.",
  ),
  window_id: integer("Native window ID. Pair with pid when selecting a specific window."),
  element: integer(
    "Element index from the current capture. A failed capture invalidates the previous frame.",
    0,
  ),
  coordinate: point(
    "[x,y] in the current capture, when an element index is unavailable. A failed capture invalidates the previous frame.",
  ),
  button: choice(buttons, "Mouse button, default left."),
  modifiers: {
    type: "array" as const,
    items: choice(modifiers, "Modifier key"),
    maxItems: 10,
    description: "Modifiers held during input.",
  },
  from_element: integer("Drag source element index.", 0),
  to_element: integer("Drag target element index.", 0),
  from_coordinate: point("Drag source [x,y] in capture coordinate space."),
  to_coordinate: point("Drag target [x,y] in capture coordinate space."),
  direction: choice(directions, "Scroll direction."),
  amount: integer("Scroll ticks (default 3)."),
  value: string("Value or visible option label for set_value."),
  text: string("Text to type."),
  keys: string("Key or key combination, such as ctrl+a or escape.", 256),
  seconds: {
    type: "number" as const,
    minimum: 0,
    maximum: 30,
    description: "Seconds to wait (default 1).",
  },
  raise_window: boolean(
    "focus_app: explicitly raise the target window. Incompatible with background delivery.",
  ),
  delivery_mode: choice(
    deliveryModes,
    "Omit for background-first delivery. If the user requires background only, specify background on every input and never switch routes or tools. For sequence, omit this field or set background once at the top level; all steps inherit that choice and must omit delivery_mode. If the user explicitly requests foreground, specify foreground directly; it can raise the target and requires normal approval.",
  ),
  bring_to_front: boolean(
    "Persistently raise the target before foreground input; requires its own approval. Capture is read-only and cannot raise a window.",
  ),
  path: {
    type: "array" as const,
    items: point("A point in the current screenshot coordinate space."),
    minItems: 2,
    maxItems: 128,
    description: "One stroke in the current screenshot. Supply path or paths, not both.",
  },
  paths: {
    type: "array" as const,
    items: {
      type: "array" as const,
      items: point("A point in the current screenshot coordinate space."),
      minItems: 2,
      maxItems: 128,
    },
    minItems: 1,
    maxItems: 8,
    description: "Separate strokes in the same screenshot, with at most 128 points total.",
  },
  path_style: choice(
    ["continuous", "bezier", "linear", "segmented"],
    "Continuous holds the button through waypoints (default). Bezier uses cubic curves (1+3n points per stroke). Linear uses exactly two points per stroke. Segmented releases between successive waypoint pairs (at most eight segments total).",
  ),
  speed_profile: choice(["uniform", "ease_in_out"], "Speed along each stroke (default uniform)."),
  duration_ms: integer(
    "Duration of a drag, or total duration of a drag_path, in milliseconds.",
    1,
    3000,
  ),
  selector,
  timeout_ms: integer("Maximum condition wait in milliseconds (default 3000).", 250, 10000),
  capture_after: boolean(
    "For input that needs verification, prefer capture_after=true with mode=ax to read the same approved window, including at the end of a sequence. A sequence stops at an unconfirmed step unless expect_selected verifies the requested selection independently. Use the returned observation before asking for another capture. The comparison field says whether state could be compared. AX readback may use compact element rows with current indexes; a separate capture returns full rows. Reported changes cover only uniquely matched controls and may be limited. No observed change does not prove failure, and readback never upgrades the receipt. For coordinates use som or vision. Never replay uncertain input.",
  ),
};

const sequenceFields = [
  "action",
  "selector",
  "element",
  "coordinate",
  "button",
  "modifiers",
  "from_element",
  "to_element",
  "from_coordinate",
  "to_coordinate",
  "direction",
  "amount",
  "value",
  "text",
  "keys",
  "path",
  "paths",
  "speed_profile",
  "duration_ms",
  "path_style",
  "timeout_ms",
] as const;
const sequenceProperties = {
  ...Object.fromEntries(sequenceFields.map((key) => [key, baseProperties[key]])),
  expect_selected: {
    type: "boolean" as const,
    const: true,
    description:
      "Sequence click only: true verifies that the uniquely matched role and label is selected after a single background click. An already selected control is skipped. Requires an exact role and label, with no modifiers. Later input steps must use exact role and label selectors.",
  },
  action: choice(sequenceActions, "An action on the same bound window."),
};
const properties = {
  ...baseProperties,
  plan_id: string(
    "Short name for a successful reusable sequence in this turn. With steps, save it; without steps, reuse it with fresh approval.",
    48,
  ),
  steps: {
    type: "array" as const,
    items: {
      type: "object" as const,
      properties: sequenceProperties,
      required: ["action"],
      additionalProperties: false,
    },
    minItems: 1,
    maxItems: maxNativeSequenceSteps,
    description:
      "For multiple controls that must become selected in the same window, prefer one sequence with expect_selected=true on each exact role and label click. Ordered background steps against the current window. Set delivery_mode only on the sequence itself. After an earlier step, address controls by exact AX selector, never by old indexes or pixels.",
  },
};

export const nativeSpec: DesktopToolSpec = {
  name: "computer_use",
  description:
    "Drive a Windows desktop app through cua-driver. Scope list_windows or capture to the named app. If the user asks to open a known app, call launch_app directly; the host verifies the installed registration. If the target is unclear, use clarify when available. Normal verification and approvals still apply. Use mode=ax for controls without images. Each capture replaces the previous observation; use only the latest addressing methods. For a stale address refused before dispatch, capture the same window and identify a fresh address. If the exact window is off screen, consider the separately approved focus_app recovery only when the user permits foreground. For background-only tasks set delivery_mode=background on list_windows to omit this recovery, and never raise the window. Use sequence for up to eight known background actions against one captured native window. It stops on the first timeout, refusal or unconfirmed effect unless an explicit expect_selected verifies selection independently. For multiple selections in the same window, use one sequence of exact role and label clicks with expect_selected=true. Set delivery_mode=background at the sequence root for background only; steps cannot set delivery_mode and a sequence cannot request foreground. Use exact AX selectors for wait_until and saved sequences. For verification, use capture_after=true with mode=ax. Never replay uncertain input. Windows tries background delivery first for drag and drag_path and refuses without a verified window-local route. drag_path holds through waypoints or runs separate strokes. Foreground drag_path uses a synthetic pen and can move the system pointer. Use foreground directly if the user explicitly requests it. Otherwise consider a separate foreground call only after a definite no-dispatch refusal offers that option and the task permits it; verify the same target and request normal approval. The host asks before actions or disclosures that need approval.",
  inputSchema: { type: "object", properties, required: ["action"], additionalProperties: false },
};

function isValidArgument(key: keyof typeof properties, value: unknown): boolean {
  if (String(key) === "expect_selected") return value === true;
  if (key === "steps") {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.length <= maxNativeSequenceSteps &&
      Array.from(value).every(
        (step, index) =>
          isRecord(step) &&
          typeof step.action === "string" &&
          sequenceActions.includes(step.action as (typeof sequenceActions)[number]) &&
          Object.entries(step).every(
            ([field, item]) =>
              Object.hasOwn(sequenceProperties, field) &&
              isValidArgument(field as keyof typeof properties, item),
          ) &&
          (index === 0 || !usesCapturePosition(step)) &&
          actionArguments(step, true),
      )
    );
  }
  if (key === "paths")
    return (
      Array.isArray(value) &&
      value.length >= 1 &&
      value.length <= 8 &&
      Array.from(value).every((stroke) => isValidArgument("path", stroke))
    );
  if (key === "path")
    return (
      Array.isArray(value) &&
      value.length >= 2 &&
      value.length <= 128 &&
      Array.from(value).every(isPoint)
    );
  if (key === "selector")
    return (
      isRecord(value) &&
      typeof value.label === "string" &&
      Object.entries(value).every(
        ([field, item]) =>
          Object.hasOwn(selector.properties, field) &&
          typeof item === "string" &&
          item.trim().length > 0 &&
          item === item.trim() &&
          item.length <= selector.properties[field as "label" | "role"].maxLength,
      )
    );
  if (key === "plan_id") return typeof value === "string" && /^[a-z][a-z0-9_-]{0,47}$/.test(value);
  const schema = baseProperties[key];
  switch (schema.type) {
    case "array":
      if (!Array.isArray(value)) return false;
      if ("enum" in schema.items) {
        const allowed = schema.items.enum;
        return (
          value.length <= schema.maxItems &&
          Array.from(value).every((item) => allowed.includes(item))
        );
      }
      return isPoint(value);
    case "string":
      return (
        typeof value === "string" &&
        ("enum" in schema ? schema.enum.includes(value) : value.length <= schema.maxLength)
      );
    case "integer":
      return (
        typeof value === "number" &&
        Number.isSafeInteger(value) &&
        schema.minimum <= value &&
        value <= schema.maximum
      );
    case "number":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        schema.minimum <= value &&
        value <= schema.maximum
      );
    default:
      return typeof value === "boolean";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isPoint = (value: unknown): value is [number, number] =>
  Array.isArray(value) && value.length === 2 && Array.from(value).every(Number.isSafeInteger);
const usesCapturePosition = (args: Record<string, unknown>) =>
  [
    "element",
    "coordinate",
    "from_element",
    "to_element",
    "from_coordinate",
    "to_coordinate",
    "path",
    "paths",
  ].some((key) => args[key] !== undefined);

const isExactRoleLabel = (value: unknown) =>
  isRecord(value) &&
  typeof value.role === "string" &&
  Boolean(value.role.trim()) &&
  typeof value.label === "string" &&
  Boolean(value.label.trim());

function actionArguments(args: Record<string, unknown>, nested = false) {
  if (args.action === "sequence") {
    const allowed = [
      "action",
      "pid",
      "window_id",
      "app",
      "steps",
      "plan_id",
      "delivery_mode",
      "capture_after",
      "mode",
    ];
    if (Array.isArray(args.steps)) {
      let guarded = false;
      for (const step of args.steps) {
        if (!isRecord(step)) return false;
        if (step.expect_selected === true) {
          if (args.plan_id !== undefined) return false;
          guarded = true;
        }
        if (guarded && !isExactRoleLabel(step.selector)) return false;
      }
    }
    return (
      Object.keys(args).every((key) => allowed.includes(key)) &&
      (args.delivery_mode === undefined || args.delivery_mode === "background") &&
      (args.steps !== undefined || args.plan_id !== undefined) &&
      !(
        args.plan_id &&
        Array.isArray(args.steps) &&
        args.steps.some(
          (step) => usesCapturePosition(step) || ["type", "set_value", "key"].includes(step.action),
        )
      )
    );
  }
  if (
    args.expect_selected !== undefined &&
    (!nested ||
      args.action !== "click" ||
      args.expect_selected !== true ||
      !isExactRoleLabel(args.selector) ||
      (args.button !== undefined && args.button !== "left") ||
      (Array.isArray(args.modifiers) && args.modifiers.length > 0))
  )
    return false;
  if (args.steps !== undefined || args.plan_id !== undefined) return false;
  if (args.action === "wait_until") {
    const allowed = ["action", "pid", "window_id", "app", "selector", "timeout_ms"];
    return args.selector !== undefined && Object.keys(args).every((key) => allowed.includes(key));
  }
  if (args.timeout_ms !== undefined) return false;
  if (args.action === "drag_path") {
    const allowed = [
      "action",
      "pid",
      "window_id",
      "app",
      "path",
      "paths",
      "speed_profile",
      "duration_ms",
      "path_style",
      "button",
      "modifiers",
      "delivery_mode",
      "bring_to_front",
      "capture_after",
      "mode",
    ];
    return (
      (!nested || args.bring_to_front === undefined) &&
      Object.keys(args).every((key) => allowed.includes(key)) &&
      planGesture(args) !== undefined
    );
  }
  if (
    args.path !== undefined ||
    args.paths !== undefined ||
    args.speed_profile !== undefined ||
    args.path_style !== undefined ||
    (args.duration_ms !== undefined && args.action !== "drag")
  )
    return false;
  if (
    args.selector !== undefined &&
    (!nested || !selectorActions.includes(String(args.action)) || usesCapturePosition(args))
  )
    return false;
  if (!nested) return true;
  const allowedByAction: Record<string, string[]> = {
    click: ["element", "coordinate", "selector", "button", "modifiers", "expect_selected"],
    double_click: ["element", "coordinate", "selector", "button", "modifiers"],
    right_click: ["element", "coordinate", "selector", "modifiers"],
    middle_click: ["element", "coordinate", "selector", "modifiers"],
    scroll: ["element", "coordinate", "selector", "direction", "amount"],
    set_value: ["element", "selector", "value"],
    type: ["text"],
    key: ["keys"],
    drag: [
      "from_element",
      "from_coordinate",
      "to_element",
      "to_coordinate",
      "button",
      "modifiers",
      "duration_ms",
    ],
  };
  const allowed = Object.hasOwn(allowedByAction, String(args.action))
    ? allowedByAction[String(args.action)]
    : undefined;
  if (!allowed || !Object.keys(args).every((key) => key === "action" || allowed.includes(key)))
    return false;
  switch (args.action) {
    case "click":
    case "double_click":
    case "right_click":
    case "middle_click":
      return (
        [args.selector, args.element, args.coordinate].filter((item) => item !== undefined)
          .length === 1
      );
    case "scroll":
      return (
        args.direction !== undefined &&
        [args.selector, args.element, args.coordinate].filter((item) => item !== undefined)
          .length <= 1
      );
    case "set_value":
      return (
        (args.element !== undefined || args.selector !== undefined) && args.value !== undefined
      );
    case "type":
      return args.text !== undefined;
    case "key":
      return args.keys !== undefined;
    case "drag":
      return (
        [args.from_element, args.from_coordinate].filter((item) => item !== undefined).length ===
          1 &&
        [args.to_element, args.to_coordinate].filter((item) => item !== undefined).length === 1
      );
  }
  return false;
}

export function validateNativeArguments(args: Record<string, unknown>, stage?: "initial") {
  if (
    !args ||
    !isValidArgument("action", args.action) ||
    Object.entries(args).some(
      ([key, value]) =>
        !Object.hasOwn(properties, key) || !isValidArgument(key as keyof typeof properties, value),
    ) ||
    !actionArguments(args) ||
    (args.bring_to_front && (args.action === "capture" || args.delivery_mode !== "foreground")) ||
    (args.raise_window !== undefined && args.action !== "focus_app") ||
    (args.raise_window === true && args.delivery_mode === "background") ||
    (args.window_title !== undefined &&
      (args.action !== "list_windows" ||
        typeof args.window_title !== "string" ||
        !args.window_title.trim() ||
        Object.keys(args).some(
          (key) =>
            !["action", "window_title", "app", "pid", "window_id", "delivery_mode"].includes(key),
        ))) ||
    (args.app_id !== undefined &&
      (args.action !== "launch_app" ||
        typeof args.app_id !== "string" ||
        !/^[a-f0-9]{32}$/.test(args.app_id))) ||
    (args.action === "launch_app" &&
      (!isNativeAppName(args.app) ||
        args.pid !== undefined ||
        args.window_id !== undefined ||
        args.bring_to_front !== undefined ||
        args.delivery_mode !== undefined))
  ) {
    const detail =
      stage === "initial" &&
      args?.action === "capture" &&
      (args.window_title !== undefined ||
        args.raise_window !== undefined ||
        args.bring_to_front === true)
        ? "native_capture_fields"
        : undefined;
    throw new DesktopToolError("invalid_arguments", detail);
  }
}
