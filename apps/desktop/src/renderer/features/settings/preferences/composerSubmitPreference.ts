import { createLocalPreference } from "./localPreference";

export type ComposerSubmitMode = "enter" | "ctrl-enter";

const usePreference = createLocalPreference<ComposerSubmitMode>(
  "codexBun.composer.submitKey",
  ["enter", "ctrl-enter"],
  "enter",
);

export function useComposerSubmitPreference() {
  const { value: mode, choose, saveError } = usePreference();
  return { mode, choose, saveError };
}

export type ComposerRunningSubmitIntent = "queue" | "steer";

const useRunningSubmitPreference = createLocalPreference<ComposerRunningSubmitIntent>(
  "codexBun.composer.runningSubmitIntent",
  ["steer", "queue"],
  "steer",
);

export function useComposerRunningSubmitPreference() {
  const { value: intent, choose, saveError } = useRunningSubmitPreference();
  return { intent, choose, saveError };
}
