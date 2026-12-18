import { AsyncLocalStorage } from "node:async_hooks";

const activeDeadline = new AsyncLocalStorage<() => () => void>();

// Only time spent waiting for a displayed human decision is excluded. Async
// context keeps overlapping browser and native calls on independent budgets.
export function computerExecutionDeadline(milliseconds: number) {
  const controller = new AbortController();
  let remaining = milliseconds;
  let started = performance.now();
  let closed = false;
  let pauses = 0;
  const arm = () => {
    started = performance.now();
    const timer = setTimeout(() => controller.abort(), remaining);
    timer.unref?.();
    return timer;
  };
  let timer = arm();
  function pause() {
    if (!closed && pauses++ === 0) {
      clearTimeout(timer);
      remaining -= performance.now() - started;
      if (remaining <= 0) controller.abort();
    }
    let resumed = false;
    return () => {
      if (closed || resumed || controller.signal.aborted) return;
      resumed = true;
      if (--pauses === 0) timer = arm();
    };
  }
  return {
    signal: controller.signal,
    run<T>(work: () => T) {
      // A dedicated Chrome call has a shorter budget inside the tool budget.
      const parent = activeDeadline.getStore();
      if (!parent) return activeDeadline.run(pause, work);
      return activeDeadline.run(() => {
        const resumeParent = parent();
        const resume = pause();
        return () => {
          resume();
          resumeParent();
        };
      }, work);
    },
    dispose() {
      closed = true;
      clearTimeout(timer);
    },
  };
}

export function pauseComputerExecution() {
  return activeDeadline.getStore()?.();
}
