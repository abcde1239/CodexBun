import { useCallback, useSyncExternalStore } from "react";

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
  readers.get(k)?.forEach((notify) => notify());
  localChanges.dispatchEvent(new Event("change"));
}
// One storage listener per window, even when a thread is also pinned.
const readers = new Map<string, Set<() => void>>();
function storageChanged(event: StorageEvent) {
  if (event.key === null) {
    for (const group of readers.values()) for (const notify of group) notify();
  } else {
    readers.get(event.key)?.forEach((notify) => notify());
  }
}
function subscribe(k: string, notify: () => void) {
  if (!readers.size) window.addEventListener("storage", storageChanged);
  const group = readers.get(k) ?? new Set<() => void>();
  readers.set(k, group);
  group.add(notify);
  return () => {
    group.delete(notify);
    if (!group.size) readers.delete(k);
    if (!readers.size) window.removeEventListener("storage", storageChanged);
  };
}
export function useThreadUnread(path?: string, id?: string) {
  const k = key(path ?? "", id ?? "");
  return useSyncExternalStore(
    useCallback((listener) => subscribe(k, listener), [k]),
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
  readers.get(k)?.forEach((notify) => notify());
  localChanges.dispatchEvent(new Event("change"));
}
