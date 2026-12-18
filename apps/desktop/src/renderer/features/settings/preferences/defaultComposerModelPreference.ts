import { useSyncExternalStore } from "react";
import type { ComposerModel, TurnOptions } from "@shared/composer/composerModel";

const storageKey = "codexBun.composer.defaultModel.v1";
const recentStorageKey = "codexBun.composer.recentModel.v1";
const changed = new EventTarget();
const followCodex: TurnOptions = Object.freeze({});
let cachedRaw: string | null = null;
let cachedPreference = followCodex;
let cachedRecentRaw: string | null = null;
let cachedRecent = followCodex;

function decode(raw: string | null): TurnOptions {
  if (raw === null) return followCodex;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("model" in value)) return followCodex;
    if (typeof value.model !== "string" || !value.model.trim()) return followCodex;
    return {
      model: value.model,
      ...("effort" in value && typeof value.effort === "string" && value.effort.trim()
        ? { effort: value.effort }
        : {}),
    };
  } catch {
    return followCodex;
  }
}

function readStorage(key: string, fallback: TurnOptions, recent: boolean) {
  try {
    const raw = window.localStorage.getItem(key);
    if (recent ? raw !== cachedRecentRaw : raw !== cachedRaw) {
      const value = decode(raw);
      if (recent) {
        cachedRecent = value;
        cachedRecentRaw = raw;
      } else {
        cachedPreference = value;
        cachedRaw = raw;
      }
    }
    return recent ? cachedRecent : cachedPreference;
  } catch {
    return fallback;
  }
}

function read() {
  return readStorage(storageKey, followCodex, false);
}

function readRecent() {
  return readStorage(recentStorageKey, followCodex, true);
}

function subscribe(notify: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== storageKey && event.key !== recentStorageKey) return;
    try {
      if (event.storageArea === window.localStorage) notify();
    } catch {
      // Storage is not available to this renderer.
    }
  }
  changed.addEventListener("change", notify);
  window.addEventListener("storage", onStorage);
  return () => {
    changed.removeEventListener("change", notify);
    window.removeEventListener("storage", onStorage);
  };
}

// Revalidate against the target project, not the project used to set the default.
export function resolveDefaultComposerOptions(
  preference: TurnOptions | undefined,
  models: readonly ComposerModel[],
): TurnOptions | undefined {
  const model = models.find(({ id }) => id === preference?.model);
  if (!model) return;
  const effort = preference?.effort;
  return { model: model.id, ...(effort && model.efforts.includes(effort) ? { effort } : {}) };
}

export const resolveRecentComposerOptions = resolveDefaultComposerOptions;

function save(preference: TurnOptions) {
  try {
    if (preference.model) window.localStorage.setItem(storageKey, JSON.stringify(preference));
    else window.localStorage.removeItem(storageKey);
  } catch {
    return false;
  }
  changed.dispatchEvent(new Event("change"));
  return true;
}

export function saveRecentComposerModel(preference: TurnOptions) {
  try {
    if (preference.model) window.localStorage.setItem(recentStorageKey, JSON.stringify(preference));
  } catch {
    return false;
  }
  changed.dispatchEvent(new Event("change"));
  return true;
}

export function useDefaultComposerModelPreference() {
  const preference = useSyncExternalStore(subscribe, read, () => followCodex);
  return { preference, save };
}

export function useRecentComposerModelPreference() {
  const preference = useSyncExternalStore(subscribe, readRecent, () => followCodex);
  return { preference };
}
