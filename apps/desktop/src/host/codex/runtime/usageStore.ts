import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import {
  usageRateFields,
  type UsageDay,
  type UsageLatency,
  type UsagePricing,
  type UsageRates,
  type UsageSummary,
} from "@shared/app/usageStats.ts";
import type { UsageObserver } from "./usage.ts";

function localDay(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function turnKey(thread: string, turn: string) {
  return createHash("sha256")
    .update(JSON.stringify([thread, turn]))
    .digest("hex");
}

export function usageStore(path: string, now = () => new Date()) {
  let db: DatabaseSync | undefined;
  function open() {
    if (db) return db;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const conn = new DatabaseSync(path);
    try {
      conn.exec(`PRAGMA busy_timeout=1000;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS usage (
          thread TEXT NOT NULL, cumulative INTEGER NOT NULL, day TEXT NOT NULL,
          total INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL,
          cacheWrite INTEGER NOT NULL, reasoning INTEGER NOT NULL, PRIMARY KEY(thread,cumulative));
        CREATE INDEX IF NOT EXISTS usage_day ON usage(day);
        CREATE TABLE IF NOT EXISTS latency (turn TEXT PRIMARY KEY, day TEXT NOT NULL, ms INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS latency_day_ms ON latency(day, ms);
        DROP INDEX IF EXISTS latency_day;
        CREATE TABLE IF NOT EXISTS usage_pricing (
          provider TEXT NOT NULL, model TEXT NOT NULL,
          input REAL NOT NULL, cached REAL NOT NULL, cacheWrite REAL NOT NULL, output REAL NOT NULL,
          PRIMARY KEY(provider, model));`);
      const columns = new Set(
        conn
          .prepare("PRAGMA table_info(usage)")
          .all()
          .map((row) => row.name),
      );
      if (!columns.has("costUsd")) conn.exec("ALTER TABLE usage ADD COLUMN costUsd REAL");
      if (!columns.has("provider")) conn.exec("ALTER TABLE usage ADD COLUMN provider TEXT");
      if (!columns.has("model")) conn.exec("ALTER TABLE usage ADD COLUMN model TEXT");
      conn.exec("COMMIT");
      return (db = conn);
    } catch (error) {
      conn.close();
      throw error;
    }
  }
  function setPricing({ provider, model, rates }: UsagePricing) {
    if (
      typeof provider !== "string" ||
      !provider.trim() ||
      provider.length > 200 ||
      typeof model !== "string" ||
      !model.trim() ||
      model.length > 200 ||
      (rates !== null &&
        (!rates ||
          !usageRateFields.every(
            (key) => Number.isFinite(rates[key]) && rates[key] >= 0 && rates[key] <= 1_000_000,
          )))
    )
      throw new Error("Invalid usage pricing");
    if (rates === null) {
      open()
        .prepare("DELETE FROM usage_pricing WHERE provider = ? AND model = ?")
        .run(provider.trim(), model.trim());
    } else {
      open()
        .prepare("INSERT OR REPLACE INTO usage_pricing VALUES (?, ?, ?, ?, ?, ?)")
        .run(provider.trim(), model.trim(), ...usageRateFields.map((key) => rates[key]));
    }
    return true;
  }
  const record: UsageObserver = ({ threadId, total, last, identity: reported }) => {
    // One engine usage update per posted sample. Replayed cumulative snapshots identify the same sample.
    const conn = open();
    const identity =
      reported && reported.provider.length <= 200 && reported.model.length <= 200
        ? reported
        : undefined;
    const rates =
      identity &&
      (conn
        .prepare(
          "SELECT input, cached, cacheWrite, output FROM usage_pricing WHERE provider = ? AND model = ?",
        )
        .get(identity.provider, identity.model) as UsageRates | undefined);
    const uncached = last.inputTokens - last.cachedInputTokens - last.cacheWriteInputTokens;
    // Reads and writes are input details. Reasoning is already part of output.
    const cost =
      rates && uncached >= 0 && last.reasoningOutputTokens <= last.outputTokens
        ? (uncached * rates.input +
            last.cachedInputTokens * rates.cached +
            last.cacheWriteInputTokens * rates.cacheWrite +
            last.outputTokens * rates.output) /
          1_000_000
        : null;
    conn
      .prepare(`INSERT OR IGNORE INTO usage
        (thread, cumulative, day, total, input, output, cached, cacheWrite, reasoning, costUsd, provider, model)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        createHash("sha256").update(threadId).digest("hex"),
        total.totalTokens,
        localDay(now()),
        last.totalTokens,
        last.inputTokens,
        last.outputTokens,
        last.cachedInputTokens,
        last.cacheWriteInputTokens,
        last.reasoningOutputTokens,
        cost,
        identity?.provider ?? null,
        identity?.model ?? null,
      );
  };
  function firstText(thread: string, turn: string, ms: number) {
    if (!Number.isFinite(ms)) return;
    try {
      open()
        .prepare("INSERT OR IGNORE INTO latency VALUES (?,?,?)")
        .run(turnKey(thread, turn), localDay(now()), Math.max(0, Math.round(ms)));
    } catch {
      /* Optional telemetry must never interrupt a reply. */
    }
  }
  function summary(): UsageSummary {
    const today = now();
    const days: UsageDay[] = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(today);
      date.setDate(date.getDate() - 29 + i);
      return {
        day: localDay(date),
        total: 0,
        input: 0,
        output: 0,
        cached: 0,
        cacheWrite: 0,
        reasoning: 0,
        samples: 0,
        costUsd: null,
        pricedSamples: 0,
        latencySum: 0,
        latencyCount: 0,
      };
    });
    const conn = open();
    const first = days[0]!.day,
      last = days[29]!.day;
    const usage = conn
      .prepare(`SELECT day, sum(total) AS total, sum(input) AS input, sum(output) AS output,
      sum(cached) AS cached, sum(cacheWrite) AS cacheWrite, sum(reasoning) AS reasoning, count(*) AS samples,
      sum(costUsd) AS costUsd, count(costUsd) AS pricedSamples
      FROM usage WHERE day BETWEEN ? AND ? GROUP BY day`)
      .all(first, last);
    const latency = conn
      .prepare(`SELECT day, sum(ms) AS latencySum, count(*) AS latencyCount
      FROM latency WHERE day BETWEEN ? AND ? GROUP BY day`)
      .all(first, last);
    const byDay = new Map(days.map((d) => [d.day, d]));
    for (const row of [...usage, ...latency]) Object.assign(byDay.get(String(row.day))!, row);
    // Rank the actual samples, compressing equal millisecond values before sorting.
    const percentiles = conn.prepare(`WITH histogram AS (
      SELECT ms, count(*) AS frequency FROM latency WHERE day BETWEEN ? AND ? GROUP BY ms
    ), ranked AS (
      SELECT ms, sum(frequency) OVER (ORDER BY ms) AS rank, sum(frequency) OVER () AS count
      FROM histogram
    )
    SELECT coalesce(max(count), 0) AS count,
      min(CASE WHEN rank >= (count * 95 + 99) / 100 THEN ms END) AS p95,
      min(CASE WHEN rank >= (count * 99 + 99) / 100 THEN ms END) AS p99
    FROM ranked`);
    const pricingRows = conn
      .prepare(`WITH identities AS (
      SELECT provider, model FROM usage_pricing
      UNION
      SELECT provider, model FROM usage WHERE day BETWEEN ? AND ? AND provider IS NOT NULL
    )
    SELECT i.provider, i.model, p.input, p.cached, p.cacheWrite, p.output
    FROM identities i LEFT JOIN usage_pricing p USING (provider, model)
    ORDER BY p.provider IS NULL, i.provider, i.model LIMIT 100`)
      .all(first, last);
    return {
      days,
      latency: {
        7: percentiles.get(days[23]!.day, last) as UsageLatency,
        30: percentiles.get(first, last) as UsageLatency,
      },
      pricing: pricingRows.map(({ provider, model, input, cached, cacheWrite, output }) => ({
        provider: String(provider),
        model: String(model),
        rates: input === null ? null : ({ input, cached, cacheWrite, output } as UsageRates),
      })),
    };
  }
  return {
    record,
    firstText,
    summary,
    setPricing,
    close() {
      db?.close();
      db = undefined;
    },
  };
}
