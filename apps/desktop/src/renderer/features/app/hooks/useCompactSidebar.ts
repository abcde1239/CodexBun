import { useSyncExternalStore } from "react";
const compactQuery = "(max-width: 640px)";
function subscribeCompact(notify: () => void) {
  const media = window.matchMedia?.(compactQuery);
  media?.addEventListener("change", notify);
  return () => media?.removeEventListener("change", notify);
}
const isCompact = () => window.matchMedia?.(compactQuery).matches ?? false;

export function useCompactSidebar() {
  return useSyncExternalStore(subscribeCompact, isCompact, () => false);
}
