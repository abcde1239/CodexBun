import { useSyncExternalStore } from "react";

export function createLocalPreference<const Value extends string>(
  key: string,
  allowed: readonly Value[],
  fallback: Value,
) {
  const changes = new EventTarget();
  let unsaved: Value | undefined;
  // Snapshots must be stable between notifications. Keep their full value and
  // save status together so all consumers observe the same transition.
  const saved = new Map(allowed.map((value) => [value, { value, saveError: false }]));
  const failed = new Map(allowed.map((value) => [value, { value, saveError: true }]));
  const defaultSnapshot = { value: fallback, saveError: false };

  function read() {
    if (unsaved !== undefined) return failed.get(unsaved) ?? defaultSnapshot;
    try {
      return saved.get(window.localStorage.getItem(key) as Value) ?? defaultSnapshot;
    } catch {
      return defaultSnapshot;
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

  function choose(value: string) {
    // Do not store or apply unexpected values from older or malformed clients.
    const next = saved.get(value as Value)?.value;
    if (next === undefined) return;
    try {
      window.localStorage.setItem(key, next);
      unsaved = undefined;
    } catch {
      unsaved = next;
    }
    changes.dispatchEvent(new Event("change"));
  }

  return function usePreference() {
    const snapshot = useSyncExternalStore(subscribe, read, () => defaultSnapshot);
    return { ...snapshot, choose };
  };
}
