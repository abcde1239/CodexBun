import { useCallback, useSyncExternalStore } from "react";

// Plain, device-local notes. No terminal, process environment or repository file consumes these values.
export const setupSnippetLimit = 4096;
const signal = new EventTarget();
const keyFor = (path: string) => `codexBun.projectSetupText.v1:${path}`;
function read(key: string) {
  try {
    const text = window.localStorage.getItem(key) ?? "";
    return text.length <= setupSnippetLimit ? text : null;
  } catch {
    return null;
  }
}
export function useSavedSetupSnippet(path: string) {
  const key = keyFor(path);
  const subscribe = useCallback(
    (notify: () => void) => {
      function storage(event: StorageEvent) {
        if (event.key !== null && event.key !== key) return;
        try {
          if (event.storageArea === window.localStorage) notify();
        } catch {
          /* unavailable */
        }
      }
      window.addEventListener("storage", storage);
      signal.addEventListener(key, notify);
      return () => {
        window.removeEventListener("storage", storage);
        signal.removeEventListener(key, notify);
      };
    },
    [key],
  );
  return useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
}
export function saveSetupSnippet(path: string, expected: string, next: string) {
  if (!path || next.length > setupSnippetLimit) return "invalid";
  const key = keyFor(path);
  try {
    const current = read(key);
    if (current === null) return "unavailable";
    if (current !== expected) {
      signal.dispatchEvent(new Event(key));
      return "stale";
    }
    if (next) window.localStorage.setItem(key, next);
    else window.localStorage.removeItem(key);
  } catch {
    return "unavailable";
  }
  signal.dispatchEvent(new Event(key));
  return "saved";
}
