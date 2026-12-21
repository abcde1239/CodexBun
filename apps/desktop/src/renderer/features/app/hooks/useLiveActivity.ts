import { useState, useEffect } from "react";
import { subscribeActivity } from "@renderer/services/platform/electrobun";
import { pruneActivity, recentLifetime, type ActivityView } from "../utils/liveActivity";
export function useLiveActivity(visible: boolean) {
  const [rows, setRows] = useState<ActivityView[]>([]);
  useEffect(
    () =>
      !visible
        ? undefined
        : subscribeActivity(({ rows }) => setRows(pruneActivity(rows, Date.now()))),
    [visible],
  );
  useEffect(() => {
    const end = rows.filter((row) => row.result).sort((a, b) => a.at - b.at)[0];
    if (!end) return;
    const timer = setTimeout(
      () => setRows((old) => pruneActivity(old, Date.now())),
      Math.max(1, end.at + recentLifetime - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [rows]);
  return rows;
}
