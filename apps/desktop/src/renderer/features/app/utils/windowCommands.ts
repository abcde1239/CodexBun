import { windowCommandLabels } from "../locale";
export { windowCommandLabels } from "../locale";
export type WindowCommandId =
  | "newChat"
  | "openFolder"
  | "openSettings"
  | "goBack"
  | "goForward"
  | "openActivity"
  | "openHelp";

export type WindowCommand = { run: () => unknown; enabled?: boolean; disabledReason?: string };
export type WindowCommands = Partial<Record<WindowCommandId, WindowCommand>>;

export const windowCommandIds = Object.keys(windowCommandLabels) as WindowCommandId[];

type ShortcutDigit = "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
export type WindowShortcut =
  | "Control+Alt+U"
  | "Control+N"
  | "Control+O"
  | "Control+,"
  | "Alt+ArrowLeft"
  | "Alt+ArrowRight"
  | `Control+Shift+${ShortcutDigit}`;
export type WindowShortcutBindings = Readonly<Record<WindowCommandId, WindowShortcut | null>> & {
  readonly alternatives?: Readonly<Partial<Record<WindowCommandId, WindowShortcut>>>;
};

export const defaultWindowShortcutBindings: WindowShortcutBindings = Object.freeze({
  newChat: "Control+N",
  openFolder: "Control+O",
  openSettings: "Control+,",
  goBack: "Alt+ArrowLeft",
  goForward: "Alt+ArrowRight",
  openActivity: "Control+Alt+U",
  openHelp: null,
});

export function isCustomShortcut(value: unknown): value is `Control+Shift+${ShortcutDigit}` {
  return typeof value === "string" && /^Control\+Shift\+[1-9]$/.test(value);
}

// Keep each historical default reserved for its owner. Restoring one row never
// evicts another. New bindings stay away from plain navigation, OS accelerators,
// AltGr, native editing keys and the independently managed Composer send chords.
export function isWindowShortcutForCommand(
  command: WindowCommandId,
  value: unknown,
): value is WindowShortcut | null {
  return value === defaultWindowShortcutBindings[command] || isCustomShortcut(value);
}

export function findWindowShortcutConflict(
  bindings: WindowShortcutBindings,
  command: WindowCommandId,
  value: WindowShortcut | null,
) {
  return (
    value &&
    windowCommandIds.find(
      (other) =>
        other !== command &&
        (bindings[other] === value || bindings.alternatives?.[other] === value),
    )
  );
}

export function getWindowShortcutLabel(
  command: WindowCommandId,
  bindings = defaultWindowShortcutBindings,
  slot: "primary" | "alternative" = "primary",
) {
  const chord = slot === "primary" ? bindings[command] : bindings.alternatives?.[command];
  return chord?.replace("Control", "Ctrl").replace("ArrowLeft", "←").replace("ArrowRight", "→");
}

export function getWindowAriaShortcuts(command: WindowCommandId, bindings: WindowShortcutBindings) {
  return (
    [bindings[command], bindings.alternatives?.[command]].filter(Boolean).join(" ") || undefined
  );
}

export function isWindowShortcutInputIgnored(event: KeyboardEvent) {
  return (
    event.defaultPrevented ||
    event.isComposing ||
    event.keyCode === 229 ||
    event.getModifierState("AltGraph") ||
    (event.altKey && event.ctrlKey && (event.shiftKey || event.key.toLowerCase() !== "u"))
  );
}

export function readWindowShortcut(event: KeyboardEvent): WindowShortcut | undefined {
  if (event.repeat || event.metaKey || isWindowShortcutInputIgnored(event)) return;
  if (event.ctrlKey && event.altKey) return "Control+Alt+U";
  if (event.ctrlKey && !event.altKey) {
    if (event.shiftKey) {
      // Shift changes the printed character on many layouts. Use the number row
      // (not the keypad) for this intentionally bounded set of shortcuts.
      const value = `Control+Shift+${event.code.slice(5)}`;
      if (event.code.startsWith("Digit") && isCustomShortcut(value)) return value;
      return;
    }
    switch (event.key.toLowerCase()) {
      case "n":
        return "Control+N";
      case "o":
        return "Control+O";
      case ",":
        return "Control+,";
    }
  }
  if (event.altKey && !event.shiftKey) {
    if (event.key === "ArrowLeft") return "Alt+ArrowLeft";
    if (event.key === "ArrowRight") return "Alt+ArrowRight";
  }
}

export function getWindowCommandForShortcut(
  event: KeyboardEvent,
  bindings = defaultWindowShortcutBindings,
): WindowCommandId | undefined {
  const chord = readWindowShortcut(event);
  if (chord)
    return windowCommandIds.find(
      (id) => bindings[id] === chord || bindings.alternatives?.[id] === chord,
    );
}

const protectedControls =
  'textarea, select, input:not([type="button"]), [contenteditable]:not([contenteditable="false"]), ' +
  '[role~="textbox"], [role~="searchbox"], [role~="combobox"], [role~="spinbutton"], ' +
  '[role~="slider"], [role~="listbox"]';

function isProtectedShortcutTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    ((target instanceof HTMLElement && target.isContentEditable) ||
      target.closest(protectedControls))
  );
}

// Called by App after Settings and menu handling. This is the only owner of
// keyboard consumption, not the matcher, editor or application menu.
export function dispatchWindowShortcut(
  event: KeyboardEvent,
  commands: WindowCommands,
  bindings = defaultWindowShortcutBindings,
) {
  const id = getWindowCommandForShortcut(event, bindings);
  const command = id ? commands[id] : undefined;
  if (
    !command ||
    command.enabled === false ||
    document.designMode === "on" ||
    document.querySelector("dialog[open]") ||
    event.composedPath().some(isProtectedShortcutTarget) ||
    isProtectedShortcutTarget(event.target) ||
    isProtectedShortcutTarget(document.activeElement)
  )
    return;
  event.preventDefault();
  void command.run();
}
