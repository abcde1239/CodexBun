import { useCallback, useLayoutEffect, useRef } from "react";
import type { ProjectToolRequest } from "@renderer/features/projectTools/components/ProjectTools";

// Opening the split pane rewraps earlier turns. Keeping scrollTop alone can
// displace a link by several screens in a long conversation.
export function usePreviewReadingPosition(open: boolean, request?: ProjectToolRequest) {
  const anchor = useRef<{ link: HTMLElement; viewport: HTMLElement; offset: number } | null>(null);
  const capture = useCallback((link: HTMLElement | null) => {
    anchor.current = null;
    const viewport = link?.closest<HTMLElement>(".chat-transcript");
    if (!link || !viewport?.clientHeight) return;
    // Leave the tail to the transcript's existing follow policy. Also respect a
    // reader who has scrolled the original link out of view while previewing.
    if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 1) return;
    const bounds = viewport.getBoundingClientRect();
    const rect = link.getBoundingClientRect();
    if (rect.top < bounds.bottom && rect.bottom > bounds.top)
      anchor.current = { link, viewport, offset: rect.top - bounds.top };
  }, []);
  useLayoutEffect(() => {
    const previous = anchor.current;
    anchor.current = null;
    if (!previous || !previous.link.isConnected || !previous.viewport.clientHeight) return;
    const { link, viewport, offset } = previous;
    viewport.scrollTop +=
      link.getBoundingClientRect().top - viewport.getBoundingClientRect().top - offset;
  }, [open, request]);
  return capture;
}
