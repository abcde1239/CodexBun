import type { ProviderChange } from "@shared/settings/providerSettings";
const listeners = new Set<(event: ProviderChange) => void>();
export function observeProvider(listener: (event: ProviderChange) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function publishProvider(event: ProviderChange) {
  for (const listener of listeners) listener(event);
}
