import { useCallback, useEffect, useRef, useState } from "react";
import { getWindowChromeState } from "@renderer/services/platform/windowChrome";

export function useWindowChrome(desktop: boolean) {
  const [state, setState] = useState({ custom: false, maximized: false });
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++request.current;
    try {
      const next = await getWindowChromeState();
      if (sequence === request.current) setState(next);
      return true;
    } catch {
      // Keep the last confirmed caption rather than stranding a frameless window.
      return false;
    }
  }, []);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let timer: number | undefined;
    let frame: number | undefined;
    let retryDelay = 500;
    const sync = async () => {
      window.clearTimeout(timer);
      if (!(await refresh()) && active) {
        window.clearTimeout(timer);
        timer = window.setTimeout(schedule, retryDelay);
        retryDelay = Math.min(5000, retryDelay * 2);
      } else retryDelay = 500;
    };
    function schedule() {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        void sync();
      });
    }
    void sync();
    window.addEventListener("resize", schedule);
    window.addEventListener("focus", schedule);
    return () => {
      active = false;
      request.current++;
      window.clearTimeout(timer);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [desktop, refresh]);
  return { ...state, refresh };
}
