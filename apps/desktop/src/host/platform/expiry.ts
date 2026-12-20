// One unref'ed timer per small cache. Do not pin weakly owned engine data.
type Cache = Map<string, { expires: number }>;
const timers = new WeakMap<Cache, ReturnType<typeof setTimeout>>();
function sweep(ref: WeakRef<Cache>) {
  const cache = ref.deref();
  if (cache) scheduleExpiry(cache);
}
export function scheduleExpiry(cache: Cache) {
  clearTimeout(timers.get(cache));
  timers.delete(cache);
  const now = performance.now();
  let next = Infinity;
  for (const [key, entry] of cache) {
    if (entry.expires <= now) cache.delete(key);
    else next = Math.min(next, entry.expires);
  }
  if (next === Infinity) return;
  const timer = setTimeout(sweep, Math.ceil(next - now), new WeakRef(cache));
  timer.unref?.();
  timers.set(cache, timer);
}
