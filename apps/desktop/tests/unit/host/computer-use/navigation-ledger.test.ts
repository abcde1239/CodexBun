import { expect, test, vi } from "vite-plus/test";
import { createNavigationLedger } from "@host/tools/browser/userProfile/navigationLedger.ts";

const href = "https://example.test/video?id=7#t=0";

test("new turns share only the matching thread and Chrome window's pending navigation", () => {
  const owner = createNavigationLedger();
  const first = owner.forThread("thread-a");
  first.mark("chrome-a", "https://EXAMPLE.test:443/video?id=7#t=0", true);

  const next = owner.forThread("thread-a");
  expect(next.has("chrome-a", href)).toBe(true);
  expect(next.has("chrome-b", href)).toBe(false);
  expect(next.has("chrome-a", "https://example.test/video?id=7#t=10")).toBe(false);
  expect(owner.forThread("thread-b").has("chrome-a", href)).toBe(false);
  expect(createNavigationLedger().forThread("thread-a").has("chrome-a", href)).toBe(false);

  next.mark("chrome-a", href, false);
  expect(first.has("chrome-a", href)).toBe(false);
  first.mark("chrome-a", href, true);
  owner.close();
  expect(next.has("chrome-a", href)).toBe(false);
  next.mark("chrome-a", href, true);
  expect(owner.forThread("thread-a").has("chrome-a", href)).toBe(false);
});

test("recovery reads cannot extend the pending navigation's lifetime", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(1_000);
  try {
    const ledger = createNavigationLedger();
    ledger.mark("chrome-a", href, true);
    clock.mockReturnValue(600_999);
    expect(ledger.has("chrome-a", href)).toBe(true);
    clock.mockReturnValue(601_000);
    expect(ledger.has("chrome-a", href)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

test("the window owner caps pending navigation across threads", () => {
  const owner = createNavigationLedger();
  owner.forThread("thread-a").mark("chrome-a", href, true);
  const newer = owner.forThread("thread-b");
  for (let i = 0; i < 256; i++) {
    newer.mark("chrome-a", `https://example.test/pages/${i}`, true);
  }
  expect(owner.forThread("thread-a").has("chrome-a", href)).toBe(false);
  expect(newer.has("chrome-a", "https://example.test/pages/0")).toBe(true);
  expect(newer.has("chrome-a", "https://example.test/pages/255")).toBe(true);
});
