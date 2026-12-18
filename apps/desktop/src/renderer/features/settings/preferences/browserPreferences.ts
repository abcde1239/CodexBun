import { createLocalPreference } from "./localPreference";
export const useWebDestination = createLocalPreference(
  "codexBun.browser.web",
  ["system", "builtin"],
  "system",
);
export const useFileDestination = createLocalPreference(
  "codexBun.browser.file",
  ["preview", "editor"],
  "preview",
);
export const useFullUrl = createLocalPreference("codexBun.browser.fullUrl", ["off", "on"], "off");
export const useRememberSites = createLocalPreference(
  "codexBun.browser.rememberSites",
  ["off", "on"],
  "off",
);
