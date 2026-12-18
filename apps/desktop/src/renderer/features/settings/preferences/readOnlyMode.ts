import { createLocalPreference } from "./localPreference";

const usePreference = createLocalPreference(
  "codexBun.permissions.showReadOnly",
  ["on", "off"],
  "off",
);

export function useReadOnlyModePreference(): {
  enabled: boolean;
  setEnabled: (value: boolean) => void;
  saveError: boolean;
} {
  const { value, choose, saveError } = usePreference();
  return {
    enabled: value === "on",
    setEnabled: (enabled) => choose(enabled ? "on" : "off"),
    saveError,
  };
}

export const useDefaultChatPermission = createLocalPreference(
  "codexBun.permissions.defaultMode",
  ["inherit", "request-approval", "read-only", "auto-review"],
  "inherit",
);
