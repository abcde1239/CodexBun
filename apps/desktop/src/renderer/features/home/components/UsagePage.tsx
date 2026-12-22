import { Notification } from "@renderer/features/app/components/Notification";
import { locale } from "@codexbun/presentation/locale";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { ChevronIcon } from "@renderer/features/app/components/ChevronIcon";
import { useEffect, useRef, useState } from "react";
import type { UsageDay } from "@shared/app/usageStats.ts";
import type { useUsageStatistics } from "../hooks/useUsageStatistics";
import { usageMessages } from "../usage.messages";
import { UsagePricingForm } from "./UsagePricingForm";
import "./usage-page.css";

const number = new Intl.NumberFormat(locale);
const dollars = new Intl.NumberFormat(locale, {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});
function costLabel(cost: number) {
  return cost > 0 && cost < 0.000001 ? `< ${dollars.format(0.000001)}` : dollars.format(cost);
}
function seconds(sum: number, count: number) {
  return count
    ? usageMessages.seconds(
        (sum / count / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }),
      )
    : "—";
}

function Trend({ days, latency }: { days: UsageDay[]; latency?: boolean }) {
  const label = latency ? usageMessages.dailyLatency : usageMessages.dailyTokens;
  const values = days.map((d) =>
    latency ? (d.latencyCount ? d.latencySum / d.latencyCount : null) : d.total,
  );
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  const step = 500 / days.length;
  const x = (i: number) => (i + 0.5) * step;
  const y = (value: number) => 105 - (98 * value) / max;
  return (
    <figure className="usage-trend">
      <figcaption>{label}</figcaption>
      {values.every((v) => v === null) ? (
        <p>{usageMessages.noLatencySamples}</p>
      ) : (
        <>
          <small>{latency ? seconds(max, 1) : usageMessages.tokens(number.format(max))}</small>
          <svg viewBox="0 0 500 111" role="img" aria-label={usageMessages.chartLabel(label)}>
            {[7, 56, 105].map((v) => (
              <line key={v} x1="0" x2="500" y1={v} y2={v} className="usage-gridline" />
            ))}
            {values.map((v, i) => {
              if (v === null) return null;
              const previous = values[i - 1];
              return (
                <g key={days[i]!.day}>
                  <title>
                    {days[i]!.day} ·{" "}
                    {latency ? seconds(v, 1) : usageMessages.tokens(number.format(v))}
                  </title>
                  {latency ? (
                    <>
                      {previous != null && (
                        <line
                          x1={x(i - 1)}
                          y1={y(previous)}
                          x2={x(i)}
                          y2={y(v)}
                          stroke="currentColor"
                          strokeWidth="2"
                        />
                      )}
                      <circle cx={x(i)} cy={y(v)} r="3" fill="currentColor" />
                    </>
                  ) : (
                    <rect
                      x={x(i) - step * 0.32}
                      y={y(v)}
                      width={step * 0.64}
                      height={105 - y(v)}
                      rx="2"
                      fill="currentColor"
                    />
                  )}
                </g>
              );
            })}
          </svg>
          <div className="usage-axis">
            <span>{days[0]?.day.slice(5)}</span>
            <span>{days.at(-1)?.day.slice(5)}</span>
          </div>
        </>
      )}
    </figure>
  );
}

export function UsagePage({
  onBack,
  data,
  loading,
  error,
  refresh,
  savePricing,
}: { onBack: () => void } & ReturnType<typeof useUsageStatistics>) {
  const [range, setRange] = useState<7 | 30>(7);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  const days = data?.days.slice(-range) ?? [];
  const sum = (key: Exclude<keyof UsageDay, "day">) => days.reduce((n, d) => n + (d[key] ?? 0), 0);
  const samples = sum("samples"),
    latencyCount = sum("latencyCount");
  const pricedSamples = sum("pricedSamples");
  const latency = data?.latency[range];
  return (
    <main className="usage-page">
      <div className="usage-content">
        <button type="button" className="usage-back" onClick={onBack}>
          <ChevronIcon direction="left" />
          {usageMessages.back}
        </button>
        <header>
          <div>
            <h1 ref={title} tabIndex={-1}>
              {usageMessages.title}
            </h1>
            <p>{usageMessages.description}</p>
          </div>
          <div className="usage-actions">
            <select
              aria-label={usageMessages.rangeLabel}
              value={range}
              onChange={(e) => setRange(e.target.value === "30" ? 30 : 7)}
            >
              <option value="7">{usageMessages.last7Days}</option>
              <option value="30">{usageMessages.last30Days}</option>
            </select>
            <button type="button" disabled={loading} onClick={refresh}>
              {usageMessages.refresh}
            </button>
          </div>
        </header>
        {loading && (
          <LoadingSkeleton scene={data ? "control" : "usage"} label={usageMessages.loading} />
        )}
        {error && <Notification type="error">{usageMessages.loadFailed}</Notification>}
        {data &&
          (samples || latencyCount ? (
            <>
              <dl className="usage-metrics">
                {[
                  [usageMessages.totalTokens, samples ? number.format(sum("total")) : "—"],
                  [usageMessages.inputTokens, samples ? number.format(sum("input")) : "—"],
                  [usageMessages.outputTokens, samples ? number.format(sum("output")) : "—"],
                  [usageMessages.averageLatency, seconds(sum("latencySum"), latencyCount)],
                  [usageMessages.estimatedCost, pricedSamples ? costLabel(sum("costUsd")) : "—"],
                  [usageMessages.latencyP95, latency?.p95 == null ? "—" : seconds(latency.p95, 1)],
                  [usageMessages.latencyP99, latency?.p99 == null ? "—" : seconds(latency.p99, 1)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="usage-charts">
                <Trend days={days} />
                <Trend days={days} latency />
              </div>
              <p>
                {usageMessages.latencyExplanation(number.format(latency?.count ?? 0))}
                {latencyCount > 0 && latencyCount < 100 && ` ${usageMessages.lowSampleWarning}`}
              </p>
              <p>
                {usageMessages.costExplanation(
                  number.format(pricedSamples),
                  number.format(samples),
                )}
              </p>
              <details>
                <summary>{usageMessages.dailyDetails}</summary>
                <div
                  className="usage-table"
                  role="region"
                  aria-label={usageMessages.dailyDetailsLabel}
                  tabIndex={0}
                >
                  <table>
                    <thead>
                      <tr>
                        {[
                          usageMessages.date,
                          usageMessages.totalTokens,
                          usageMessages.input,
                          usageMessages.cacheRead,
                          usageMessages.cacheWrite,
                          usageMessages.output,
                          usageMessages.reasoning,
                          usageMessages.estimatedCost,
                          usageMessages.pricedSamples,
                          usageMessages.latencySamples,
                          usageMessages.averageLatencyShort,
                        ].map((h) => (
                          <th key={h} scope="col">
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {days
                        .slice()
                        .reverse()
                        .map((d) => (
                          <tr key={d.day}>
                            <th scope="row">{d.day}</th>
                            {[d.total, d.input, d.cached, d.cacheWrite, d.output, d.reasoning].map(
                              (v, i) => (
                                <td key={i}>{d.samples ? number.format(v) : "—"}</td>
                              ),
                            )}
                            <td>{d.costUsd == null ? "—" : costLabel(d.costUsd)}</td>
                            <td>
                              {d.pricedSamples} / {d.samples}
                            </td>
                            <td>{d.latencyCount}</td>
                            <td>{seconds(d.latencySum, d.latencyCount)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          ) : (
            <p role="status">{usageMessages.noSamples}</p>
          ))}
        {data && <UsagePricingForm pricing={data.pricing} loading={loading} save={savePricing} />}
      </div>
    </main>
  );
}
