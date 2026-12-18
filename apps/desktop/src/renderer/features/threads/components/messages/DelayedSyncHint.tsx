import { useEffect, useState, type ReactNode } from "react";

// Keep the ordinary fast path silent. Unmounting cancels the pending announcement.
export function DelayedSyncHint({
  children,
  delay = 1200,
}: {
  children: ReactNode;
  delay?: number;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), delay);
    return () => clearTimeout(timer);
  }, [delay]);
  return slow ? children : null;
}
