import { useSyncExternalStore } from "react";
import {
  defaultWindowShortcutBindings,
  findWindowShortcutConflict,
  isCustomShortcut,
  isWindowShortcutForCommand,
  windowCommandIds,
  type WindowCommandId,
  type WindowShortcut,
} from "@renderer/features/app/utils/windowCommands";

const storageKey = "codexBun.window.shortcuts.v1";
const changes = new EventTarget();
let cachedRaw: string | null = null;
let cachedBindings = defaultWindowShortcutBindings;

function decode(raw: string | null) {
  if (raw === null) return defaultWindowShortcutBindings;
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object" || Array.isArray(data))
      return defaultWindowShortcutBindings;
    const bindings = { ...defaultWindowShortcutBindings };
    for (const id of windowCommandIds) {
      if (!Object.hasOwn(data, id)) continue;
      const value = (data as Record<string, unknown>)[id];
      if (!isWindowShortcutForCommand(id, value) || findWindowShortcutConflict(bindings, id, value))
        return defaultWindowShortcutBindings;
      bindings[id] = value;
    }
    if ("alternatives" in data) {
      const saved = data.alternatives;
      if (!saved || typeof saved !== "object" || Array.isArray(saved))
        return defaultWindowShortcutBindings;
      const alternatives: Partial<Record<WindowCommandId, WindowShortcut>> = {};
      bindings.alternatives = alternatives;
      for (const id of windowCommandIds) {
        if (!Object.hasOwn(saved, id)) continue;
        const chord = (saved as Record<string, unknown>)[id];
        if (
          !bindings[id] ||
          !isCustomShortcut(chord) ||
          chord === bindings[id] ||
          findWindowShortcutConflict(bindings, id, chord)
        )
          return defaultWindowShortcutBindings;
        alternatives[id] = chord;
      }
      Object.freeze(alternatives);
    }
    return Object.freeze(bindings);
  } catch {
    return defaultWindowShortcutBindings;
  }
}

function read() {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw !== cachedRaw) {
      cachedBindings = decode(raw);
      cachedRaw = raw;
    }
    return cachedBindings;
  } catch {
    return defaultWindowShortcutBindings;
  }
}

function subscribe(notify: () => void) {
  function onStorage(event: StorageEvent) {
    try {
      if (
        (event.key === null || event.key === storageKey) &&
        event.storageArea === window.localStorage
      )
        notify();
    } catch {
      // This renderer cannot read the storage area.
    }
  }
  changes.addEventListener("change", notify);
  window.addEventListener("storage", onStorage);
  return () => {
    changes.removeEventListener("change", notify);
    window.removeEventListener("storage", onStorage);
  };
}

function save(bindings: typeof defaultWindowShortcutBindings) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(bindings));
  } catch {
    return { status: "storage-error" } as const;
  }
  changes.dispatchEvent(new Event("change"));
  return { status: "saved" } as const;
}

function choose(
  command: WindowCommandId,
  value: WindowShortcut | null,
  slot: "primary" | "alternative" = "primary",
) {
  const current = read();
  if (
    !isWindowShortcutForCommand(command, value) ||
    (slot === "alternative" && (!current[command] || !isCustomShortcut(value)))
  )
    return { status: "unsupported" } as const;
  if (value === null) return reset(command);
  const alternative = current.alternatives?.[command];
  const otherSlot = slot === "primary" ? alternative : current[command];
  const conflict =
    value === otherSlot ? command : findWindowShortcutConflict(current, command, value);
  if (conflict) return { status: "conflict", command: conflict } as const;
  if (value === (slot === "primary" ? current[command] : alternative))
    return { status: "saved" } as const;
  return save(
    slot === "primary"
      ? { ...current, [command]: value }
      : { ...current, alternatives: { ...current.alternatives, [command]: value } },
  );
}

function removeAlternative(command: WindowCommandId) {
  const current = read();
  if (!current.alternatives?.[command]) return { status: "saved" } as const;
  const alternatives = { ...current.alternatives };
  delete alternatives[command];
  return save({ ...current, alternatives });
}

function reset(command: WindowCommandId) {
  const current = read();
  if (
    current[command] === defaultWindowShortcutBindings[command] &&
    !current.alternatives?.[command]
  )
    return { status: "saved" } as const;
  const alternatives = { ...current.alternatives };
  delete alternatives[command];
  return save({ ...current, [command]: defaultWindowShortcutBindings[command], alternatives });
}

export function useWindowShortcutPreference() {
  const bindings = useSyncExternalStore(subscribe, read, () => defaultWindowShortcutBindings);
  return { bindings, choose, reset, removeAlternative };
}

export type WindowShortcutPreference = ReturnType<typeof useWindowShortcutPreference>;
