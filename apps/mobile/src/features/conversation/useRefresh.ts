import { useCallback, useRef, useState } from "react";

export function useRefresh() {
  const [revision, setRevision] = useState(0);
  const nextTap = useRef(0);
  const invalidate = useCallback(() => setRevision((value) => value + 1), []);
  function manual() {
    const now = performance.now();
    if (now < nextTap.current) return false;
    nextTap.current = now + 750;
    invalidate();
    return true;
  }
  return { revision, manual, invalidate };
}
