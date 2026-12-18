import { useLayoutEffect } from "react";
import { createLocalPreference } from "./localPreference";

export const uiFontOptions = [
  { value: "default", label: "应用默认" },
  { value: "system", label: "系统界面字体" },
  { value: "yahei", label: "Microsoft YaHei UI" },
] as const;

export const codeFontOptions = [
  { value: "default", label: "应用默认" },
  { value: "system", label: "系统等宽字体" },
  { value: "cascadia", label: "Cascadia Mono" },
] as const;

export const conversationBodySizeOptions = [
  { value: "default", label: "应用默认" },
  ...["12", "13", "14", "15", "16", "18", "20"].map((value) => ({ value, label: `${value} px` })),
];

export const codeFontSizeOptions = [
  { value: "default", label: "应用默认" },
  ...["9", "10", "11", "12", "13", "14", "15", "16"].map((value) => ({
    value,
    label: value + " px",
  })),
];

const useUiFont = createLocalPreference(
  "codexBun.appearance.uiFont",
  uiFontOptions.map(({ value }) => value),
  "default",
);
const useCodeFont = createLocalPreference(
  "codexBun.appearance.codeFont",
  codeFontOptions.map(({ value }) => value),
  "default",
);

const useCodeFontSize = createLocalPreference(
  "codexBun.appearance.codeFontSize",
  codeFontSizeOptions.map(({ value }) => value),
  "default",
);
const useConversationBodySize = createLocalPreference(
  "codexBun.appearance.conversationBodySize",
  conversationBodySizeOptions.map(({ value }) => value),
  "default",
);
const useReduceTransparency = createLocalPreference(
  "codexBun.appearance.reduceTransparency",
  ["off", "on"],
  "off",
);

export function useTypographyPreferences() {
  const ui = useUiFont();
  const code = useCodeFont();
  const codeSize = useCodeFontSize();
  const bodySize = useConversationBodySize();
  const conversationBodySize = bodySize.value;
  const reduceTransparency = useReduceTransparency();
  const codeFontSize = codeSize.value;
  const solidSurfaces = reduceTransparency.value === "on";
  const uiFont = ui.value;
  const codeFont = code.value;
  // Apply to the app's existing font tokens through the settings stylesheet.
  // Default is no override, so a future theme can still own its normal tokens.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (uiFont !== "default") root.dataset.uiFont = uiFont;
    if (codeFont !== "default") root.dataset.codeFont = codeFont;
    return () => {
      delete root.dataset.uiFont;
      delete root.dataset.codeFont;
    };
  }, [codeFont, uiFont]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    // An unset size preserves the individual readouts' normal typography.
    if (codeFontSize === "default") return;
    root.dataset.codeFontSize = codeFontSize;
    root.style.setProperty("--code-font-size", `${codeFontSize}px`);
    return () => {
      delete root.dataset.codeFontSize;
      root.style.removeProperty("--code-font-size");
    };
  }, [codeFontSize]);
  useLayoutEffect(() => {
    if (conversationBodySize === "default") return;
    const root = document.documentElement;
    root.dataset.conversationBodySize = conversationBodySize;
    root.style.setProperty("--conversation-body-size", `${conversationBodySize}px`);
    return () => {
      delete root.dataset.conversationBodySize;
      root.style.removeProperty("--conversation-body-size");
    };
  }, [conversationBodySize]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (!solidSurfaces) return;
    root.dataset.reduceTransparency = "true";
    return () => {
      delete root.dataset.reduceTransparency;
    };
  }, [solidSurfaces]);
  return { ui, code, codeSize, bodySize, reduceTransparency };
}
