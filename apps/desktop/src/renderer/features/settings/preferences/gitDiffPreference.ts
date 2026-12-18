import { createLocalPreference } from "./localPreference";

const useWhitespacePreference = createLocalPreference(
  "codexBun.git.diffIgnoreWhitespaceChanges",
  ["on", "off"],
  "off",
);

const usePreloadPreference = createLocalPreference(
  "codexBun.git.preloadDiffs",
  ["on", "off"],
  "off",
);

const useLeasePreference = createLocalPreference(
  "codexBun.git.showLeasePush",
  ["on", "off"],
  "off",
);
export function useGitLeasePushPreference() {
  return booleanPreference(useLeasePreference());
}
export function useGitDiffPreference() {
  return booleanPreference(useWhitespacePreference());
}

export function useGitDiffPreloadPreference() {
  return booleanPreference(usePreloadPreference());
}

function booleanPreference({
  value,
  choose: chooseValue,
  saveError,
}: ReturnType<typeof useWhitespacePreference>) {
  return {
    enabled: value === "on",
    choose: (enabled: boolean) => chooseValue(enabled ? "on" : "off"),
    saveError,
  };
}
