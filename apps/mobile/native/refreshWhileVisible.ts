// A refresh starts after the previous read settles. The owning screen stops the timer on blur.
export function refreshWhileVisible(
  read: (initial: boolean) => Promise<void>,
  interval: number,
  enabled = () => true,
) {
  let live = true;
  let delay = interval;
  let timer: ReturnType<typeof setTimeout>;
  async function run(initial: boolean) {
    try {
      if (initial || enabled()) await read(initial);
      delay = interval;
    } catch {
      delay = Math.min(120000, delay * 2);
    }
    if (live) timer = setTimeout(() => void run(false), delay);
  }
  void run(true);
  return () => {
    live = false;
    clearTimeout(timer);
  };
}
