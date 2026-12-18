import { useLayoutEffect, useRef } from "react";

// WebView2 also matches text fields with :focus-visible on pointer and programmatic focus.
export function useSettingsFocus(open = true) {
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!open || !root.current) return;
    const panel = root.current;
    const keyboard = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        event.key === "Tab" ||
        (event.key.startsWith("Arrow") &&
          target instanceof HTMLInputElement &&
          target.type === "radio") ||
        (target instanceof Element &&
          target.closest(".settings-select") &&
          (event.key.length === 1 ||
            event.key.startsWith("Arrow") ||
            ["Home", "End", "Enter"].includes(event.key)))
      )
        panel.dataset.keyboardFocus = "true";
    };
    const pointer = () => {
      delete panel.dataset.keyboardFocus;
    };
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointerdown", pointer, true);
    };
  }, [open]);
  return root;
}
