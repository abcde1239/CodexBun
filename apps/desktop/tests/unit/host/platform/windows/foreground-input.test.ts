import { expect, test, vi } from "vite-plus/test";
import {
  observeForegroundIdle,
  waitForForegroundIdle,
} from "@host/platform/windows/foregroundInput.ts";

function clock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += ms;
    },
  };
}

const signal = () => new AbortController().signal;

test("waits for 750 ms of quiet after recent desktop input", async () => {
  const { now, sleep } = clock();
  const read = () => [1_000 + now(), 1_000] as const;
  await expect(observeForegroundIdle(signal(), read, now, sleep)).resolves.toBe(true);
  expect(now()).toBe(750);
});

test("keeps waiting when a new input reports an older tick and times out while busy", async () => {
  const { now, sleep } = clock();
  const read = () => [1_000 + now(), now() === 0 ? 1_000 : now()] as const;
  await expect(observeForegroundIdle(signal(), read, now, sleep)).resolves.toBe(false);
  expect(now()).toBe(2_500);
});

test("allows an idle desktop across counter rollover and denies an ambiguous future tick", async () => {
  await expect(observeForegroundIdle(signal(), () => [500, 0xffff_ff00])).resolves.toBe(true);
  await expect(observeForegroundIdle(signal(), () => [500, 501])).resolves.toBe(false);
});

test("denies when the last input cannot be sampled", async () => {
  await expect(observeForegroundIdle(signal(), () => undefined)).resolves.toBe(false);
});

test("does not sample again after cancellation and skips native initialization when already canceled", async () => {
  const owner = new AbortController();
  const read = vi.fn(() => [1_000, 1_000] as const);
  const pending = observeForegroundIdle(owner.signal, read);
  owner.abort();
  await expect(pending).resolves.toBe(false);
  expect(read).toHaveBeenCalledTimes(1);
  await expect(waitForForegroundIdle(owner.signal)).resolves.toBe(false);
});

test.skipIf(process.platform === "win32")("denies foreground focus outside Windows", async () => {
  await expect(waitForForegroundIdle(signal())).resolves.toBe(false);
});
