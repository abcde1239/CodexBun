import { useEffect, useRef, useState } from "react";
import type { AccountQuota, UsageSummary } from "@shared/app/usageStats";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import "./provider-usage.css";

function duration(minutes: number | undefined, index: number) {
  if (!minutes) return `额度 ${index + 1}`;
  if (minutes % 10080 === 0) return `${minutes / 10080} 周`;
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  return minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}
const resetTime = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const count = new Intl.NumberFormat("zh-CN");
function LocalUsage({ days }: { days: UsageSummary["days"] }) {
  const week = days.slice(-7);
  return (
    <div className="provider-totals">
      {[
        ["今日", days.at(-1)?.total ?? 0],
        ["近 7 天", week.reduce((sum, d) => sum + d.total, 0)],
        ["近 30 天", days.reduce((sum, d) => sum + d.total, 0)],
      ].map(([label, value]) => (
        <div key={label}>
          {label}
          <b>{count.format(Number(value))}</b>
        </div>
      ))}
    </div>
  );
}
export function ProviderUsage({
  workspacePath,
  localOnly,
}: {
  workspacePath?: string;
  localOnly: boolean;
}) {
  const [quota, setQuota] = useState<AccountQuota | undefined>(
    localOnly ? { status: "unsupported" } : undefined,
  );
  const [local, setLocal] = useState<UsageSummary | null>();
  const [busy, setBusy] = useState(true);
  const pending = useRef(false);
  async function refresh() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const { request } = await getDesktopRpc();
      await Promise.all([
        request
          .getUsageStatistics()
          .then(setLocal)
          .catch(() => setLocal(null)),
        !localOnly &&
          request
            .getAccountQuota({ workspacePath }, { maxRequestTime: 20000 })
            .then(setQuota)
            .catch(() => setQuota({ status: "unavailable" })),
      ]);
    } catch {
      setLocal(null);
      setQuota({ status: "unavailable" });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [workspacePath, localOnly]);
  return (
    <section aria-label="用量概览" className="provider-usage" aria-busy={busy}>
      <div className="quota-head">
        <strong>{quota?.status === "unsupported" ? "本机用量 · Token" : "剩余额度"}</strong>
        {quota?.status === "ready" && quota.plan && (
          <span className="quota-plan">{quota.plan.replaceAll("_", " ")}</span>
        )}
        <SettingsIconButton
          icon="refresh"
          label="刷新用量"
          disabled={busy}
          onClick={() => void refresh()}
        />
      </div>
      {!quota ? (
        <div className="quota-skeleton" />
      ) : quota.status === "ready" ? (
        <>
          {quota.windows.map(({ remaining, minutes, resetsAt }, i) => {
            const label = duration(minutes, i);
            return (
              <div key={i} className="quota-window">
                <span>{label}</span>
                <progress aria-label={label + "剩余额度"} value={remaining} max={100} />
                <b>{remaining}%</b>
                {resetsAt && <span>{resetTime.format(resetsAt)} 重置</span>}
              </div>
            );
          })}
          {quota.credits !== undefined && <span>可用积分　{quota.credits}</span>}
          {quota.blocked && <span role="status">当前账户已受用量限制</span>}
        </>
      ) : (
        quota.status !== "unsupported" && (
          <span role="status">
            {quota.status === "signed-out" ? "登录 ChatGPT 后查看额度" : "暂时无法读取额度"}
          </span>
        )
      )}
      {quota?.status !== "unsupported" && <div className="quota-local">本机用量 · Token</div>}
      {local === undefined ? (
        <div className="quota-skeleton" />
      ) : local ? (
        <LocalUsage days={local.days} />
      ) : (
        <span>暂时无法读取本机统计</span>
      )}
    </section>
  );
}
