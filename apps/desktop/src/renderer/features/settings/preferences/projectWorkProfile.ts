import { useCallback, useSyncExternalStore } from "react";

const landingValues = ["picker", "files", "changes"] as const;
const preloadValues = ["inherit", "off", "on"] as const;
export type ProjectWorkProfile =
  `${(typeof landingValues)[number]}:${(typeof preloadValues)[number]}`;
export const defaultWorkProfile: ProjectWorkProfile = "picker:inherit";
const valid = new Set(
  landingValues.flatMap((landing) => preloadValues.map((preload) => `${landing}:${preload}`)),
);
const changes = new EventTarget();
const keyFor = (path: string) => `codexBun.projectWork.v1:${path}`;
function decode(raw: string | null): ProjectWorkProfile {
  return raw && valid.has(raw) ? (raw as ProjectWorkProfile) : defaultWorkProfile;
}
export function profileValues(profile: ProjectWorkProfile) {
  const [landing, preload] = profile.split(":") as [
    (typeof landingValues)[number],
    (typeof preloadValues)[number],
  ];
  return { landing, preload };
}
export function useProjectWorkProfile(path: string) {
  const key = keyFor(path);
  const read = useCallback(() => {
    try {
      return decode(window.localStorage.getItem(key));
    } catch {
      return defaultWorkProfile;
    }
  }, [key]);
  const subscribe = useCallback(
    (notify: () => void) => {
      function storage(event: StorageEvent) {
        if (event.key !== key && event.key !== null) return;
        try {
          if (event.storageArea === window.localStorage) notify();
        } catch {
          /* storage unavailable */
        }
      }
      changes.addEventListener(key, notify);
      window.addEventListener("storage", storage);
      return () => {
        changes.removeEventListener(key, notify);
        window.removeEventListener("storage", storage);
      };
    },
    [key],
  );
  return useSyncExternalStore(subscribe, read, () => defaultWorkProfile);
}
export function saveProjectWorkProfile(
  path: string,
  expected: ProjectWorkProfile,
  next: ProjectWorkProfile,
) {
  if (!path || !valid.has(next)) return "invalid";
  const key = keyFor(path);
  try {
    const storage = window.localStorage;
    if (decode(storage.getItem(key)) !== expected) {
      changes.dispatchEvent(new Event(key));
      return "stale";
    }
    if (next === defaultWorkProfile) storage.removeItem(key);
    else storage.setItem(key, next);
  } catch {
    return "unavailable";
  }
  changes.dispatchEvent(new Event(key));
  return "saved";
}
