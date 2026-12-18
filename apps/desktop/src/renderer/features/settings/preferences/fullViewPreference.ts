import { createLocalPreference } from "./localPreference";

export const useDefaultFullView = createLocalPreference(
  "codexBun.tools.defaultFullView",
  ["off", "on"],
  "off",
);
