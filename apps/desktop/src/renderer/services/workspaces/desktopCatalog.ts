import type { DesktopCatalogChanged } from "@shared/desktopRpc.ts";

type Listener = (event: DesktopCatalogChanged) => void;
const listeners = new Set<Listener>();

export function subscribeDesktopCatalog(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishDesktopCatalogChanged(event: DesktopCatalogChanged) {
  for (const listener of listeners) listener(event);
}
