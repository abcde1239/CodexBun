import { useSyncExternalStore } from "react";

function subscribe(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}
const visible = () => !document.hidden;
export function usePageVisible() {
  return useSyncExternalStore(subscribe, visible, () => true);
}
