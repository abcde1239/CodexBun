// Each catalog owner has one reader. Changes during a read replace the single trailing request.
export function catalogReads() {
  let pending: Promise<void> | undefined;
  let latest: (() => Promise<void>) | undefined;
  return (read: () => Promise<void>) => {
    latest = read;
    if (pending) return pending;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    pending = promise;
    void drain().then(resolve, reject);
    return promise;
  };

  async function drain() {
    let failure: { reason: unknown } | undefined;
    try {
      while (latest) {
        const next = latest;
        latest = undefined;
        try {
          await next();
        } catch (reason) {
          // Let the queued refresh run before reporting the batch failure.
          failure ??= { reason };
        }
      }
    } finally {
      pending = undefined;
    }
    if (failure) throw failure.reason;
  }
}

// Optional reads should yield to the route that made their catalog visible.
export function deferCatalogRead(read: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    const timer = window.requestIdleCallback(read, { timeout: 500 });
    return () => window.cancelIdleCallback(timer);
  }
  const timer = window.setTimeout(read, 0);
  return () => window.clearTimeout(timer);
}
