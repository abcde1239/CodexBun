import { locale } from "@codexbun/presentation/locale";
import { LoadingSkeleton } from "@renderer/features/app/components/LoadingSkeleton";
import { ChevronIcon } from "@renderer/features/app/components/ChevronIcon";
import { useEffect, useRef, useState } from "react";
import type { UsageDay } from "@shared/app/usageStats.ts";
import type { useUsageStatistics } from "../hooks/useUsageStatistics";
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
    ? (sum / count / 1000).toLocaleString(locale, { maximumFractionDigits: 2 }) + " 秒"
    : "—";
}

function Trend({ days, latency }: { days: UsageDay[]; latency?: boolean }) {
  const label = latency ? "每日平均首字耗时" : "每日 Token 用量";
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
        <p>暂无首字样本</p>
      ) : (
        <>
          <small>{latency ? seconds(max, 1) : number.format(max) + " Token"}</small>
          <svg viewBox="0 0 500 111" role="img" aria-label={label + "，精确数值见每日明细"}>
            {[7, 56, 105].map((v) => (
              <line key={v} x1="0" x2="500" y1={v} y2={v} className="usage-gridline" />
            ))}
            {values.map((v, i) => {
              if (v === null) return null;
              const previous = values[i - 1];
              return (
                <g key={days[i]!.day}>
                  <title>
                    {days[i]!.day} · {latency ? seconds(v, 1) : number.format(v) + " Token"}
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
          返回工作区
        </button>
        <header>
          <div>
            <h1 ref={title} tabIndex={-1}>
              用量统计
            </h1>
            <p>本机 CodexBun 从启用统计起记录的用量，按本地日期汇总。</p>
          </div>
          <div className="usage-actions">
            <select
              aria-label="统计时间范围"
              value={range}
              onChange={(e) => setRange(e.target.value === "30" ? 30 : 7)}
            >
              <option value="7">最近 7 天</option>
              <option value="30">最近 30 天</option>
            </select>
            <button type="button" disabled={loading} onClick={refresh}>
              刷新
            </button>
          </div>
        </header>
        {loading && <LoadingSkeleton scene={data ? "control" : "usage"} label="正在读取用量" />}
        {error && <p role="alert">无法读取本地统计，请刷新重试。</p>}
        {data &&
          (samples || latencyCount ? (
            <>
              <dl className="usage-metrics">
                {[
                  ["总 Token", samples ? number.format(sum("total")) : "—"],
                  ["输入 Token", samples ? number.format(sum("input")) : "—"],
                  ["输出 Token", samples ? number.format(sum("output")) : "—"],
                  ["平均首字耗时", seconds(sum("latencySum"), latencyCount)],
                  ["估算费用", pricedSamples ? costLabel(sum("costUsd")) : "—"],
                  ["首字 P95", latency?.p95 == null ? "—" : seconds(latency.p95, 1)],
                  ["首字 P99", latency?.p99 == null ? "—" : seconds(latency.p99, 1)],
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
                首字从宿主开始处理发送到收到第一段非空助手正文计时。平均值、P95 和 P99 共用{" "}
                {number.format(latency?.count ?? 0)} 个回合样本。
                {latencyCount > 0 && latencyCount < 100 && " 样本较少，尾部百分位可能接近最大值。"}
              </p>
              <p>
                费用估算覆盖 {number.format(pricedSamples)} / {number.format(samples)} 个用量样本。
                未定价样本（含旧记录）不计入金额。
              </p>
              <details>
                <summary>每日明细</summary>
                <div className="usage-table" role="region" aria-label="每日用量明细" tabIndex={0}>
                  <table>
                    <thead>
                      <tr>
                        {[
                          "日期",
                          "总 Token",
                          "输入",
                          "缓存读取",
                          "缓存写入",
                          "输出",
                          "推理输出",
                          "估算费用",
                          "计价样本",
                          "首字样本",
                          "平均首字",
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
            <p role="status">所选时段暂无样本。在 CodexBun 中发送消息后，可刷新查看。</p>
          ))}
        {data && <UsagePricingForm pricing={data.pricing} loading={loading} save={savePricing} />}
      </div>
    </main>
  );
}
