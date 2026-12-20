import { locale } from "@codexbun/presentation/locale";
import { useEffect, useRef, useState } from "react";
import type { AccountQuota, UsageSummary } from "@shared/app/usageStats";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";
import { SettingsIconButton } from "../controls/SettingsIconButton";
import { providerUsageMessages as messages } from "./locale";
import "./provider-usage.css";

function duration(minutes: number | undefined, index: number) {
  if (!minutes) return messages.quotaWindow(index + 1);
  if (minutes % 10080 === 0) return messages.weeks(minutes / 10080);
  if (minutes % 1440 === 0) return messages.days(minutes / 1440);
  return minutes % 60 === 0 ? messages.hours(minutes / 60) : messages.minutes(minutes);
}
const resetTime = new Intl.DateTimeFormat(locale, {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const count = new Intl.NumberFormat(locale);
function LocalUsage({ days }: { days: UsageSummary["days"] }) {
  const week = days.slice(-7);
  return (
    <div className="provider-totals">
      {[
        [messages.today, days.at(-1)?.total ?? 0],
        [messages.last7Days, week.reduce((sum, d) => sum + d.total, 0)],
        [messages.last30Days, days.reduce((sum, d) => sum + d.total, 0)],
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
    <section aria-label={messages.overview} className="provider-usage" aria-busy={busy}>
      <div className="quota-head">
        <strong>
          {quota?.status === "unsupported" ? messages.localUsage : messages.remainingQuota}
        </strong>
        {quota?.status === "ready" && quota.plan && (
          <span className="quota-plan">{quota.plan.replaceAll("_", " ")}</span>
        )}
        <SettingsIconButton
          icon="refresh"
          label={messages.refreshUsage}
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
                <progress
                  aria-label={messages.windowRemaining(label)}
                  value={remaining}
                  max={100}
                />
                <b>{remaining}%</b>
                {resetsAt && <span>{messages.resetsAt(resetTime.format(resetsAt))}</span>}
              </div>
            );
          })}
          {quota.credits !== undefined && <span>{messages.availableCredits(quota.credits)}</span>}
          {quota.blocked && <span role="status">{messages.usageLimited}</span>}
        </>
      ) : (
        quota.status !== "unsupported" && (
          <span role="status">
            {quota.status === "signed-out" ? messages.signInToSeeQuota : messages.quotaUnavailable}
          </span>
        )
      )}
      {quota?.status !== "unsupported" && <div className="quota-local">{messages.localUsage}</div>}
      {local === undefined ? (
        <div className="quota-skeleton" />
      ) : local ? (
        <LocalUsage days={local.days} />
      ) : (
        <span>{messages.localUsageUnavailable}</span>
      )}
    </section>
  );
}
