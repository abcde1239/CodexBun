import { useCallback, useLayoutEffect, useRef, type UIEvent } from "react";

function movedUpWithoutClamp(top: number, previousTop: number, bottom: number) {
  // A smaller scroll range may clamp the old offset to the new tail without user input.
  return top < previousTop && (previousTop <= bottom || top < bottom - 1);
}

function readingAnchor(viewport: HTMLDivElement) {
  const rect = viewport.getBoundingClientRect();
  // Hit-test only the visible document, never scan the transcript on streaming updates.
  for (const inset of [16, 48, 96]) {
    const node = viewport.ownerDocument.elementFromPoint?.(
      rect.left + rect.width / 2,
      rect.top + inset,
    );
    if (!node || node === viewport || !viewport.contains(node)) continue;
    const block = node.closest("p, li, pre, tr, h1, h2, h3, blockquote, summary") ?? node;
    if (block !== viewport && viewport.contains(block) && !block.matches(".chat-column")) {
      return { block, offset: block.getBoundingClientRect().top - rect.top };
    }
  }
  return null;
}

export function useTranscriptScroll(
  revision: unknown,
  onAwayChange?: (away: boolean) => void,
  firstMountedId?: string,
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const anchor = useRef<ReturnType<typeof readingAnchor>>(null);
  const following = useRef(true);
  const selecting = useRef(false);
  const lastTop = useRef<number | null>(null);

  const resumeFollowing = useCallback(() => {
    const viewport = viewportRef.current;
    anchor.current = null;
    following.current = true;
    selecting.current = false;
    lastTop.current = viewport?.clientHeight ? viewport.scrollTop : null;
  }, []);

  const pauseFollowing = useCallback(() => {
    following.current = false;
    const viewport = viewportRef.current;
    anchor.current = viewport?.clientHeight ? readingAnchor(viewport) : null;
    lastTop.current = viewport?.scrollTop ?? null;
    if (viewport)
      onAwayChange?.(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1);
  }, [onAwayChange]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const detach = () => {
      // Layout can change before the native scroll moves or dispatches its event.
      following.current = false;
      lastTop.current = viewport.scrollTop;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target !== viewport ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        !viewport.clientHeight
      ) {
        return;
      }
      if (event.key === "End" && !event.shiftKey) {
        // End explicitly returns to the tail, even if native scrolling is delayed or a no-op.
        resumeFollowing();
        return;
      }
      const scrollsUp = event.shiftKey
        ? event.key === " "
        : event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home";
      if (scrollsUp && viewport.scrollTop > 0) detach();
    };
    const onWheel = (event: WheelEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        event.deltaY >= 0 ||
        !viewport.clientHeight ||
        viewport.scrollTop <= 0
      ) {
        return;
      }
      // A nested reader that consumes the wheel does not move the transcript.
      for (
        let target = event.target instanceof Element ? event.target : null;
        target && target !== viewport;
        target = target.parentElement
      ) {
        if (target.clientHeight === 0 || target.scrollHeight <= target.clientHeight) continue;
        const { overflowY, overscrollBehaviorY } = getComputedStyle(target);
        if (
          /^(auto|scroll|overlay)$/.test(overflowY) &&
          (target.scrollTop > 0 || /^(contain|none)$/.test(overscrollBehaviorY))
        ) {
          return;
        }
      }
      detach();
    };
    const doc = viewport.ownerDocument;
    const onSelection = () => {
      const selection = doc.getSelection();
      selecting.current = Boolean(
        selection && !selection.isCollapsed && viewport.contains(selection.anchorNode),
      );
    };
    doc.addEventListener("selectionchange", onSelection);
    viewport.addEventListener("keydown", onKeyDown);
    viewport.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      doc.removeEventListener("selectionchange", onSelection);
      viewport.removeEventListener("keydown", onKeyDown);
      viewport.removeEventListener("wheel", onWheel);
    };
  }, [resumeFollowing]);

  const followBottom = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport?.clientHeight) {
      // Hidden panes have no usable scroll position; keep the last follow decision.
      anchor.current = null;
      lastTop.current = null;
      onAwayChange?.(false);
      return;
    }
    const top = viewport.scrollTop;
    const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (selecting.current && bottom - top > 1) following.current = false;
    if (!following.current) {
      const saved = anchor.current;
      // Do not undo user movement, history jumps or native scroll anchoring.
      if (saved && viewport.contains(saved.block) && top === lastTop.current) {
        const delta =
          saved.block.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top -
          saved.offset;
        if (Math.abs(delta) >= 0.5) viewport.scrollTop = Math.min(bottom, Math.max(0, top + delta));
      } else {
        anchor.current = readingAnchor(viewport);
      }
      lastTop.current = viewport.scrollTop;
      onAwayChange?.(bottom - lastTop.current > 1);
      return;
    }
    // Scrollbar and touch movement can be visible before the scroll event is dispatched.
    if (lastTop.current !== null && movedUpWithoutClamp(top, lastTop.current, bottom)) {
      lastTop.current = top;
      following.current = false;
      anchor.current = readingAnchor(viewport);
      onAwayChange?.(bottom - top > 1);
      return;
    }
    onAwayChange?.(false);
    if (top !== bottom) viewport.scrollTop = bottom;
    lastTop.current = viewport.scrollTop;
  }, [onAwayChange]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(followBottom);
    observerRef.current = observer;
    observer.observe(viewport);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [followBottom]);

  useLayoutEffect(() => {
    // Prepending history changes the first mounted row without changing the streaming tail.
    followBottom();
    const observer = observerRef.current;
    if (!observer || contentRef.current || !viewportRef.current) return;
    // Side chat has no content wrapper and retains only a bounded number of turn rows.
    const rows = Array.from(viewportRef.current.children);
    for (const row of rows) observer.observe(row);
    return () => {
      for (const row of rows) observer.unobserve(row);
    };
  }, [revision, firstMountedId, followBottom]);

  function onScroll({ currentTarget: viewport }: UIEvent<HTMLDivElement>) {
    if (!viewport.clientHeight) {
      anchor.current = null;
      lastTop.current = null;
      onAwayChange?.(false);
      return;
    }
    const top = viewport.scrollTop;
    onAwayChange?.(viewport.scrollHeight - viewport.clientHeight - top > 1);
    const previousTop = lastTop.current;
    lastTop.current = top;
    // Neither a restored position nor a delayed event at the same offset is user movement.
    if (previousTop === null || top === previousTop) return;
    const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (movedUpWithoutClamp(top, previousTop, bottom)) {
      following.current = false;
    } else if (top > previousTop && bottom - top <= 1) {
      // Allow fractional pixels, not a touchpad bounce near the tail.
      following.current = true;
    }
    anchor.current = following.current ? null : readingAnchor(viewport);
  }

  return { viewportRef, contentRef, onScroll, resumeFollowing, pauseFollowing };
}
