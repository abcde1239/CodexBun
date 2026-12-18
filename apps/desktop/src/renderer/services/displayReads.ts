// One cache per window and data source. Callers may give partial displays a short retry interval.
export function displayReads<T>(
  ttl: number,
  complete: (value: T) => boolean = () => true,
  staleFor = 0,
  partialRetryMs = 0,
) {
  const cached = new Map<string, { value: T; expires: number; discard: number }>();
  const pending = new Map<string, { request: Promise<T>; refresh: boolean }>();
  // A single wakeup per source, even when many projects are visited. Stale results
  // remain available until the end of the existing stale-while-refresh window.
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function sweep() {
    const now = performance.now();
    let next = Infinity;
    for (const [key, entry] of cached) {
      if (entry.discard <= now) cached.delete(key);
      else next = Math.min(next, entry.discard);
    }
    expiry = next === Infinity ? undefined : setTimeout(sweep, Math.ceil(next - now));
  }
  return {
    peek(key: string): { value: T; stale: boolean } | undefined {
      const saved = cached.get(key);
      const now = performance.now();
      if (!saved || saved.discard <= now) return;
      return { value: saved.value, stale: saved.expires <= now };
    },
    read(key: string, load: () => Promise<T>, refresh = false): Promise<T> {
      const running = pending.get(key);
      // An explicit refresh may require a stronger host read than ordinary callers.
      if (running && (!refresh || running.refresh)) return running.request;
      const saved = cached.get(key);
      if (!refresh && saved && saved.expires > performance.now()) {
        cached.delete(key);
        cached.set(key, saved);
        return Promise.resolve(saved.value);
      }
      if (saved && saved.discard <= performance.now()) cached.delete(key);
      const request = load()
        .then((value) => {
          const fresh = complete(value);
          if (
            pending.get(key)?.request === request &&
            (fresh || staleFor > 0 || partialRetryMs > 0)
          ) {
            const expires = performance.now() + (fresh ? ttl : partialRetryMs);
            cached.delete(key);
            cached.set(key, { value, expires, discard: expires + staleFor });
            if (cached.size > 24) cached.delete(cached.keys().next().value!);
            if (expiry === undefined || !fresh) {
              clearTimeout(expiry);
              sweep();
            }
          }
          return value;
        })
        .finally(() => {
          if (pending.get(key)?.request === request) pending.delete(key);
        });
      pending.set(key, { request, refresh });
      return request;
    },
    clear(this: void) {
      clearTimeout(expiry);
      expiry = undefined;
      cached.clear();
      pending.clear();
    },
  };
}
