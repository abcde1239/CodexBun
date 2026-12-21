// Leave time for the managed service's graceful stop and forced-stop confirmation.
// Electrobun starts its own native shutdown timeout only after Utils.quit().
const shutdownGraceMs = 5_000;

export async function drainWindowResources(actions: Record<string, () => unknown>) {
  const pending = new Set(Object.keys(actions));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      console.warn("Desktop shutdown timed out waiting for", [...pending]);
      resolve();
    }, shutdownGraceMs);
  });
  // Start every owner in this turn: workspace.close() persists the sidebar synchronously.
  const cleanup = Object.entries(actions).map(async ([name, close]) => {
    try {
      await close();
    } catch (error) {
      console.warn(`Desktop shutdown failed to close ${name}`, error);
    } finally {
      pending.delete(name);
    }
  });
  try {
    await Promise.race([Promise.all(cleanup), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
