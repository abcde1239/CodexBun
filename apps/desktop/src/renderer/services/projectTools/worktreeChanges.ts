// Window-local hints only. The host still verifies the selected project and all writes.
const listeners = new Set<(path: string) => void>();

export function invalidateWorktree(workspacePath: string) {
  for (const listener of listeners) listener(workspacePath);
}

export function onWorktreeChange(listener: (path: string) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
