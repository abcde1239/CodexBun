const listeners = new Set<() => void>();
let revision = 0;
export const resourceRevision = () => revision;

export function observeResourceChanges(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishResourceChange() {
  revision++;
  for (const listener of listeners) listener();
}
