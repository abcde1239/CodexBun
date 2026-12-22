import { useCallback, useEffect, useMemo, useState } from "react";

// Renderer navigation bookmarks; never mutate the host's project or thread catalog.
export type SidebarPin = { path: string; threadId: string | null; title: string };
export const sidebarPinsKey = "codexBun.sidebarPins.v1";
export const pinKey = (pin: Pick<SidebarPin, "path" | "threadId">) =>
  JSON.stringify([pin.path, pin.threadId]);

function readPins(): SidebarPin[] {
  const data: unknown = JSON.parse(localStorage.getItem(sidebarPinsKey) ?? "[]");
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  return data.filter((pin): pin is SidebarPin => {
    if (
      !pin ||
      typeof pin.path !== "string" ||
      !pin.path ||
      typeof pin.title !== "string" ||
      !(pin.threadId === null || (typeof pin.threadId === "string" && pin.threadId))
    )
      return false;
    const key = pinKey(pin);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function loadPins(): SidebarPin[] {
  try {
    return readPins();
  } catch {
    return [];
  }
}
// A storage event reaches other windows, not another subscriber in this renderer.
const windowChanges = new EventTarget();
// A failed write is still the current preference for consumers in this window.
let unsavedPins: SidebarPin[] | undefined;
let pinConsumers = 0;
export function subscribeSidebarPins(listener: () => void) {
  windowChanges.addEventListener("change", listener);
  return () => windowChanges.removeEventListener("change", listener);
}

export function trayPinnedThreads() {
  return loadPins()
    .filter((entry) => entry.threadId !== null)
    .slice(0, 200)
    .map(pinKey);
}
export function useSidebarPins() {
  const [pins, setPins] = useState(() => unsavedPins ?? loadPins());
  const [saveError, setSaveError] = useState(unsavedPins !== undefined);
  const keys = useMemo(() => new Set(pins.map(pinKey)), [pins]);
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (
        event.storageArea !== localStorage ||
        (event.key !== null && event.key !== sidebarPinsKey)
      )
        return;
      unsavedPins = undefined;
      setPins(loadPins());
      setSaveError(false);
    }
    window.addEventListener("storage", sync);
    function shared(event: Event) {
      const change = (event as CustomEvent<{ pins: SidebarPin[]; saveError: boolean }>).detail;
      setPins(change.pins);
      setSaveError(change.saveError);
    }
    windowChanges.addEventListener("change", shared);
    pinConsumers++;
    setPins(unsavedPins ?? loadPins());
    setSaveError(unsavedPins !== undefined);
    return () => {
      window.removeEventListener("storage", sync);
      windowChanges.removeEventListener("change", shared);
      if (--pinConsumers === 0) unsavedPins = undefined;
    };
  }, []);
  const toggle = useCallback(
    (pin: SidebarPin) => {
      const key = pinKey(pin);
      // Apply the displayed intent to the newest preference, including changes from another window.
      let base = unsavedPins ?? pins;
      if (unsavedPins === undefined) {
        try {
          base = readPins();
        } catch {
          /* Keep the in-window list if storage is unavailable. */
        }
      }
      const present = base.some((item) => pinKey(item) === key);
      const next = keys.has(key)
        ? base.filter((item) => pinKey(item) !== key)
        : present
          ? base
          : [...base, pin];
      let failed = false;
      try {
        localStorage.setItem(sidebarPinsKey, JSON.stringify(next));
      } catch {
        failed = true;
      }
      unsavedPins = failed ? next : undefined;
      setPins(next);
      setSaveError(failed);
      windowChanges.dispatchEvent(
        new CustomEvent("change", { detail: { pins: next, saveError: failed } }),
      );
    },
    [keys, pins],
  );
  return useMemo(() => ({ pins, keys, toggle, saveError }), [pins, keys, toggle, saveError]);
}
export type SidebarPins = ReturnType<typeof useSidebarPins>;
