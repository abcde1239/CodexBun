// Start all cleanup synchronously (including native will-close hooks), then wait
// for every owner before reporting errors, including synchronous exceptions.
export async function releaseResources(...actions: (() => unknown)[]) {
  const results = await Promise.allSettled(actions.map(async (action) => action()));
  const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  if (errors.length) throw new AggregateError(errors, "资源清理失败。");
}

export function onceOnClose(cleanup: () => Promise<void>) {
  let shutdown: Promise<void> | undefined;
  return () => {
    if (!shutdown) {
      const receipt = Promise.withResolvers<void>();
      shutdown = receipt.promise;
      try {
        receipt.resolve(cleanup());
      } catch (error) {
        receipt.reject(error);
      }
    }
    return shutdown;
  };
}
