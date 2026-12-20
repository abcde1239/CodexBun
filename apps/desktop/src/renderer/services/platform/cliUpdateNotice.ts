import type { CliUpdateNotice } from "@shared/app/cliManagement";

// Keep the last transition across rail/compact switches, but never across restarts.
let current: CliUpdateNotice = null;
const listeners = new Set<() => void>();
export function publishCliUpdate(next: CliUpdateNotice) {
  current = next;
  for (const listener of listeners) listener();
}
export function subscribeCliUpdate(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const readCliUpdate = () => current;
