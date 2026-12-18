import { useLayoutEffect, useState, type RefObject } from "react";
import type { BrowserFrame } from "@shared/computer/browserTab";
import { sendBrowserTab } from "@renderer/services/projectTools/browserTab";

export function useBrowserSurfaceLayout(
  surface: RefObject<HTMLDivElement | null>,
  session: string,
  visible: boolean,
) {
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const node = surface.current;
    if (!node || !session) return;
    let applied: string | undefined;
    let pending: string | undefined;
    let latestSignature: string | undefined;
    let attempts = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let frameId = 0;
    let disposed = false;
    setFailed(false);
    function sync() {
      frameId = 0;
      const rect = node!.getBoundingClientRect();
      let frame: BrowserFrame | null = null;
      if (
        visible &&
        !document.hidden &&
        rect.width &&
        rect.height &&
        !node!.closest("[hidden], [inert]") &&
        !document.querySelector("dialog:modal") &&
        !Array.from(
          document.querySelectorAll(
            '[role="dialog"], [role="menu"], [role="listbox"], :popover-open',
          ),
        ).some((el) => {
          const box = el.getBoundingClientRect();
          return (
            box.width &&
            box.height &&
            box.left < rect.right &&
            box.right > rect.left &&
            box.top < rect.bottom &&
            box.bottom > rect.top
          );
        })
      ) {
        const x = Math.max(0, rect.left),
          y = Math.max(0, rect.top);
        const width = Math.min(innerWidth, rect.right) - x,
          height = Math.min(innerHeight, rect.bottom) - y;
        if (
          width > 0 &&
          height > 0 &&
          [
            [0.02, 0.02],
            [0.5, 0.5],
            [0.98, 0.98],
          ].every(([dx, dy]) => document.elementFromPoint(x + width * dx, y + height * dy) === node)
        )
          frame = { x, y, width, height };
      }
      const signature = JSON.stringify(frame);
      if (signature !== latestSignature) {
        latestSignature = signature;
        attempts = 0;
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      if (
        signature === applied ||
        pending !== undefined ||
        retryTimer !== undefined ||
        attempts >= 2
      )
        return;
      pending = signature;
      attempts++;
      void sendBrowserTab({ key: session, action: "layout", frame }).then(
        () => {
          if (disposed) return;
          applied = signature;
          pending = undefined;
          setFailed(false);
          // Resize or visibility can change while the previous layout is in flight.
          schedule();
        },
        () => {
          if (disposed) return;
          pending = undefined;
          // The host might have received the request without an acknowledgement.
          applied = undefined;
          setFailed(true);
          if (latestSignature !== signature) {
            schedule();
          } else if (attempts < 2) {
            retryTimer = setTimeout(() => {
              retryTimer = undefined;
              schedule();
            }, 250);
          }
        },
      );
    }
    function schedule() {
      if (!frameId) frameId = requestAnimationFrame(sync);
    }
    sync();
    if (!visible)
      return () => {
        disposed = true;
        clearTimeout(retryTimer);
        cancelAnimationFrame(frameId);
      };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style", "open", "hidden", "inert"],
    });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("toggle", schedule, true);
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      cancelAnimationFrame(frameId);
      resize.disconnect();
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("toggle", schedule, true);
    };
  }, [surface, visible, session]);
  return Boolean(session && failed);
}
