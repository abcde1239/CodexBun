import { createLocalPreference } from "./localPreference";

export const useMarkdownLinePreference = createLocalPreference(
  "codexBun.composer.markdownLines",
  ["off", "on"],
  "off",
);
export const useMarkdownShortcutPreference = createLocalPreference(
  "codexBun.composer.markdownShortcuts",
  ["off", "on"],
  "off",
);
export const useComposerControlShortcuts = createLocalPreference(
  "codexBun.composer.controlShortcuts",
  ["off", "on"],
  "off",
);
