export function scheduleWorktreeRecovery(collect: () => Promise<unknown>) {
  let running: Promise<unknown> | undefined;
  let stopped = false;
  function sweep() {
    if (stopped || running) return;
    running = collect()
      .catch(() => console.warn("工作树自动回收暂未完成。"))
      .finally(() => {
        running = undefined;
      });
  }
  const first = setTimeout(sweep, 60_000);
  const interval = setInterval(sweep, 60 * 60_000);
  first.unref();
  interval.unref();
  return {
    stop() {
      stopped = true;
      clearTimeout(first);
      clearInterval(interval);
    },
    drain: () => running,
  };
}
