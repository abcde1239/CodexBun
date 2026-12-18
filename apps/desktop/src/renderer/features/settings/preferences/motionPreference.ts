import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createLocalPreference } from "./localPreference";

export const motionOptions = [
  { value: "system", label: "跟随系统" },
  { value: "on", label: "开启" },
  { value: "off", label: "关闭" },
] as const;

export const useMotionPreference = createLocalPreference(
  "codexBun.appearance.motion",
  motionOptions.map(({ value }) => value),
  "system",
);

export function useMotionEnabled() {
  const { value } = useMotionPreference();
  const [system] = useState(() => {
    const media = globalThis.window?.matchMedia?.("(prefers-reduced-motion: no-preference)");
    return {
      subscribe: (notify: () => void) => {
        media?.addEventListener("change", notify);
        return () => media?.removeEventListener("change", notify);
      },
      read: () => media?.matches ?? false,
    };
  });
  const enabled = useSyncExternalStore(system.subscribe, system.read, () => false);
  return value === "system" ? enabled : value === "on";
}

export function useApplyMotionPreference() {
  const enabled = useMotionEnabled();
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.motion = enabled ? "on" : "off";
    return () => {
      delete root.dataset.motion;
    };
  }, [enabled]);
}
