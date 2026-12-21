import { useSyncExternalStore } from "react";

function sidebarBreakpoint(query: string) {
  function subscribe(notify: () => void) {
    const media = window.matchMedia?.(query);
    media?.addEventListener("change", notify);
    return () => media?.removeEventListener("change", notify);
  }
  const matches = () => window.matchMedia?.(query).matches ?? false;
  return function useBreakpoint() {
    return useSyncExternalStore(subscribe, matches, () => false);
  };
}

export const useCompactSidebar = sidebarBreakpoint("(max-width: 640px)");
export const useSplitSidebar = sidebarBreakpoint("(max-width: 900px)");
