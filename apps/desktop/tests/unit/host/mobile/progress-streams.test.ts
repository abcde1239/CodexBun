import { expect, test, vi } from "vite-plus/test";
import { createProgressStreams } from "@host/app/mobile/progressStreams.ts";
test("broken snapshots release the four subscriber slots and allow reconnect", async () => {
  const streams = createProgressStreams();
  const signal = new AbortController().signal;
  const subscribe = (snapshot: () => never) =>
    streams.subscribe(
      "op",
      signal,
      () => true,
      () => {},
      snapshot,
    );
  const broken = vi.fn((): never => {
    throw Error("gone");
  });
  try {
    for (let i = 0; i < 5; i++) expect(await subscribe(broken).text()).toBe("");
    const response = streams.subscribe(
      "op",
      signal,
      () => false,
      () => {},
      () => ({ status: "completed", reply: "ok" }),
    );
    expect(await response.json()).toEqual({ status: "completed", reply: "ok" });
  } finally {
    streams.close();
  }
});
