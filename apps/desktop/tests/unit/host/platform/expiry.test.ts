import { expect, test, vi } from "vite-plus/test";
import { scheduleExpiry } from "@host/platform/expiry.ts";
test("idle expiry keeps replacement deadlines and drops the final timer", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  try {
    const cache = new Map([
      ["history", { expires: 6000 }],
      ["short", { expires: 2000 }],
    ]);
    scheduleExpiry(cache);
    vi.advanceTimersByTime(2000);
    expect([...cache.keys()]).toEqual(["history"]);
    cache.set("history", { expires: 15000 });
    scheduleExpiry(cache);
    vi.advanceTimersByTime(4000);
    expect(cache.size).toBe(1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(9000);
    expect(cache.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
