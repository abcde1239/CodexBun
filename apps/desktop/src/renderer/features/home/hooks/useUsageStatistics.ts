import { useCallback, useEffect, useRef, useState } from "react";
import type { UsagePricing, UsageSummary } from "@shared/app/usageStats";
import { getDesktopRpc } from "@renderer/services/platform/electrobun";

export function useUsageStatistics(ready: boolean, open: boolean) {
  const [data, setData] = useState<UsageSummary>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const lastRead = useRef<number | undefined>(undefined);
  const refresh = useCallback(() => {
    if (pending.current) return pending.current;
    setLoading(true);
    setError(false);
    pending.current = (async () => {
      try {
        const rpc = await getDesktopRpc();
        const value = await rpc.request.getUsageStatistics();
        setData(value);
        lastRead.current = Date.now();
      } catch {
        lastRead.current = undefined;
        setError(true);
      } finally {
        pending.current = undefined;
        setLoading(false);
      }
    })();
    return pending.current;
  }, []);
  useEffect(() => {
    if (
      ready &&
      open &&
      (lastRead.current === undefined || Date.now() - lastRead.current >= 60_000)
    )
      void refresh();
  }, [ready, open, refresh]);
  async function savePricing(pricing: UsagePricing) {
    const rpc = await getDesktopRpc();
    await rpc.request.setUsagePricing(pricing);
    await pending.current;
    await refresh();
  }
  return { data, loading, error, refresh, savePricing };
}
