import { useSyncExternalStore } from "react";

const prefix = "codexBun.unread.";
const localChanges = new EventTarget();
export function subscribeTrayUnread(listener: () => void) {
  localChanges.addEventListener("change", listener);
  return () => localChanges.removeEventListener("change", listener);
}

export function trayUnreadThreads() {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix) && localStorage.getItem(key) === "1")
      .slice(0, 200)
      .map((key) => key.slice(prefix.length));
  } catch {
    return [];
  }
}
function key(path: string, id: string) {
  return prefix + JSON.stringify([path, id]);
}
export function markThreadRead(path: string, id: string) {
  const k = key(path, id);
  try {
    if (localStorage.getItem(k) === null) return;
    localStorage.removeItem(k);
  } catch {
    return;
  }
  localChanges.dispatchEvent(new Event(k));
  localChanges.dispatchEvent(new Event("change"));
}
export function useThreadUnread(path?: string, id?: string) {
  const k = key(path ?? "", id ?? "");
  return useSyncExternalStore(
    (listener) => {
      const storage = (event: StorageEvent) => {
        if (event.key === null || event.key === k) listener();
      };
      window.addEventListener("storage", storage);
      localChanges.addEventListener(k, listener);
      return () => {
        window.removeEventListener("storage", storage);
        localChanges.removeEventListener(k, listener);
      };
    },
    () => {
      try {
        return localStorage.getItem(k) === "1";
      } catch {
        return false;
      }
    },
    () => false,
  );
}
export function markThreadUnread(path: string, id: string) {
  const k = key(path, id);
  localStorage.setItem(k, "1");
  localChanges.dispatchEvent(new Event(k));
  localChanges.dispatchEvent(new Event("change"));
}
