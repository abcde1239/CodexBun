import { useSyncExternalStore } from "react";

const key = "codexBun.notifications.sidebarUnreadBadge";
const changes = new EventTarget();
type Preference = "on" | "off";
type Snapshot = Preference | "unsaved-on" | "unsaved-off";
let unsaved: Snapshot | undefined;

function read(): Snapshot {
  if (unsaved) return unsaved;
  try {
    return window.localStorage.getItem(key) === "off" ? "off" : "on";
  } catch {
    return "on";
  }
}

function subscribe(notify: () => void) {
  function sync(event: StorageEvent) {
    if (event.key !== null && event.key !== key) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    unsaved = undefined;
    notify();
  }
  window.addEventListener("storage", sync);
  changes.addEventListener("change", notify);
  return () => {
    window.removeEventListener("storage", sync);
    changes.removeEventListener("change", notify);
  };
}

function choose(enabled: boolean) {
  const next: Preference = enabled ? "on" : "off";
  try {
    window.localStorage.setItem(key, next);
    unsaved = undefined;
  } catch {
    unsaved = `unsaved-${next}` as const;
  }
  // Storage events only reach other windows; update this window even if saving fails.
  changes.dispatchEvent(new Event("change"));
}

export function useSidebarUnreadBadgePreference() {
  const snapshot = useSyncExternalStore(subscribe, read);
  return {
    enabled: snapshot === "on" || snapshot === "unsaved-on",
    saveError: snapshot.startsWith("unsaved-"),
    choose,
  };
}
