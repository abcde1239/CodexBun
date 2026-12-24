// Per-window only. No settled values, mutation tickets or user actions are cached.
export function sharedProjectRead<T>() {
  const pending = new Map<string, { owner: object; read: Promise<T>; started: number }>();
  return {
    clear() {
      pending.clear();
    },
    run(owner: object, key: string, load: () => Promise<T>) {
      const active = pending.get(key);
      const started = performance.now();
      if (active?.owner === owner && started - active.started < 500) return active.read;
      const read = load().finally(() => {
        if (pending.get(key)?.read === read) pending.delete(key);
      });
      pending.set(key, { owner, read, started });
      return read;
    },
  };
}
