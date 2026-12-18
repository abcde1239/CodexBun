import { useLayoutEffect, useState } from "react";

export type ThemePreference = "system" | "light" | "dark";
const key = "codexBun.appearance";
function parsePreference(value: unknown): ThemePreference {
  return value === "light" || value === "dark" ? value : "system";
}
function readPreference() {
  try {
    return parsePreference(window.localStorage.getItem(key));
  } catch {
    return "system";
  }
}
function applyTheme(preference: ThemePreference, systemDark: boolean) {
  document.documentElement.dataset.theme =
    preference === "system" ? (systemDark ? "dark" : "light") : preference;
}
const query = "(prefers-color-scheme: dark)";
export function applyStartupTheme() {
  applyTheme(readPreference(), window.matchMedia?.(query).matches ?? false);
}

// Mirrors CodexMonitor's layout hook: the preference changes the root, not the chat tree.
export function useThemePreference() {
  const [preference, setPreference] = useState<ThemePreference>(readPreference);
  const [saveError, setSaveError] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia?.(query);
    const update = () => applyTheme(preference, media?.matches ?? false);
    update();
    if (preference !== "system") return;
    media?.addEventListener("change", update);
    return () => media?.removeEventListener("change", update);
  }, [preference]);
  useLayoutEffect(() => {
    function sync(event: StorageEvent) {
      if (event.storageArea !== window.localStorage || (event.key !== null && event.key !== key))
        return;
      setPreference(parsePreference(event.newValue));
      setSaveError(false);
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  function choose(value: string) {
    const next = parsePreference(value);
    setPreference(next);
    try {
      window.localStorage.setItem(key, next);
      setSaveError(false);
    } catch {
      setSaveError(true);
    }
  }
  return { preference, choose, saveError };
}
