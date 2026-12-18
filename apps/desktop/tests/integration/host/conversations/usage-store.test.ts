import { expect, test } from "vite-plus/test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { usageStore } from "@host/codex/runtime/usageStore.ts";

test("counts each observed model sample once across midnight and restarts, with one latency per turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "usage-test-"));
  let day = new Date(2026, 5, 21, 12);
  const open = () => usageStore(join(root, "test.sqlite"), () => day);
  let stats = open();
  const last = {
    totalTokens: 10,
    inputTokens: 7,
    cachedInputTokens: 2,
    cacheWriteInputTokens: 0,
    outputTokens: 3,
    reasoningOutputTokens: 1,
  };
  const sample = (n: number) => ({
    threadId: "thread",
    turnId: "turn",
    last,
    total: { ...last, totalTokens: n },
  });
  try {
    await stats.record(sample(2000));
    stats.firstText("thread", "turn", 850);
    stats.close();
    day = new Date(2026, 5, 22, 12);
    stats = open();
    await stats.record(sample(2000));
    await stats.record({ ...sample(2000), turnId: "second-turn-with-same-snapshot" });
    await stats.record(sample(2010));
    stats.firstText("thread", "turn", 9000);
    expect(stats.summary().days.slice(-2)).toMatchObject([
      {
        day: "2026-06-21",
        total: 10,
        input: 7,
        output: 3,
        cached: 2,
        reasoning: 1,
        samples: 1,
        latencyCount: 1,
        latencySum: 850,
      },
      { day: "2026-06-22", total: 10, samples: 1, latencyCount: 0, latencySum: 0 },
    ]);
  } finally {
    stats.close();
    rmSync(root, { force: true, recursive: true });
  }
});

test("migrates legacy rows and prices only new matched samples using disjoint token buckets", async () => {
  const root = mkdtempSync(join(tmpdir(), "usage-cost-"));
  const path = join(root, "test.sqlite");
  const date = new Date(2026, 5, 22, 12);
  const legacy = new DatabaseSync(path);
  legacy.exec(`CREATE TABLE usage (
    thread TEXT NOT NULL, cumulative INTEGER NOT NULL, day TEXT NOT NULL, total INTEGER NOT NULL,
    input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL,
    cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL, PRIMARY KEY(thread,cumulative)
  );
  INSERT INTO usage VALUES ('legacy', 130, '2026-06-22', 130, 100, 30, 25, 15, 12);`);
  legacy.close();
  let stats = usageStore(path, () => date);
  const identity = { provider: "fixture", model: "exact-model" };
  const last = {
    inputTokens: 100,
    cachedInputTokens: 25,
    cacheWriteInputTokens: 15,
    outputTokens: 30,
    reasoningOutputTokens: 12,
    totalTokens: 130,
  };
  const sample = (n: number) => ({
    threadId: "thread",
    turnId: "turn",
    identity,
    last,
    total: { ...last, totalTokens: n },
  });
  try {
    await stats.record(sample(130));
    stats.setPricing({ ...identity, rates: { input: 10, cached: 2, cacheWrite: 20, output: 30 } });
    stats.close();
    stats = usageStore(path, () => date);
    await stats.record(sample(130)); // Replay does not fill in a formerly unknown price.
    await stats.record(sample(260));
    await stats.record({ ...sample(390), identity: { ...identity, provider: "other" } });
    await stats.record({ ...sample(520), last: { ...last, cacheWriteInputTokens: 80 } });
    stats.setPricing({ ...identity, rates: { input: 0, cached: 0, cacheWrite: 0, output: 0 } });
    await stats.record(sample(650));
    stats.setPricing({ ...identity, rates: null });
    await stats.record(sample(780));
    const day = stats.summary().days.at(-1)!;
    expect(day).toMatchObject({ samples: 7, pricedSamples: 2, total: 910 });
    expect(day.costUsd).toBeCloseTo((60 * 10 + 25 * 2 + 15 * 20 + 30 * 30) / 1_000_000, 12);
    const db = new DatabaseSync(path);
    try {
      expect(
        db.prepare("SELECT costUsd FROM usage WHERE thread = 'legacy'").get()?.costUsd,
      ).toBeNull();
    } finally {
      db.close();
    }
  } finally {
    stats.close();
    rmSync(root, { force: true, recursive: true });
  }
});

test("uses exact nearest ranks from each calendar window and preserves missing latency", () => {
  const root = mkdtempSync(join(tmpdir(), "usage-latency-"));
  let date = new Date(2026, 5, 1, 12);
  const stats = usageStore(join(root, "test.sqlite"), () => date);
  try {
    expect(stats.summary().latency[7]).toEqual({ count: 0, p95: null, p99: null });
    stats.firstText("thread", "expired", 99999);
    date = new Date(2026, 5, 2, 12);
    for (let i = 0; i < 100; i++) stats.firstText("thread", String(i), 1000 + i);
    date = new Date(2026, 5, 25, 12);
    stats.firstText("thread", "recent-start", 1);
    date = new Date(2026, 6, 1, 12);
    stats.firstText("thread", "recent-end", 2);
    stats.firstText("thread", "recent-end", 20000);
    stats.firstText("thread", "invalid", NaN);
    expect(stats.summary().latency).toEqual({
      7: { count: 2, p95: 2, p99: 2 },
      30: { count: 102, p95: 1094, p99: 1098 },
    });
  } finally {
    stats.close();
    rmSync(root, { force: true, recursive: true });
  }
});
