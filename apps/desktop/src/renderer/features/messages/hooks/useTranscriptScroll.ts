import { useCallback, useLayoutEffect, useRef, type UIEvent } from "react";

function movedUpWithoutClamp(top: number, previousTop: number, bottom: number) {
  // A smaller scroll range may clamp the old offset to the new tail without user input.
  return top < previousTop && (previousTop <= bottom || top < bottom - 1);
}

export function useTranscriptScroll(
  revision: unknown,
  threshold: number,
  onAwayChange?: (away: boolean) => void,
) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const following = useRef(true);
  const lastTop = useRef<number | null>(null);

  const resumeFollowing = useCallback(() => {
    const viewport = viewportRef.current;
    following.current = true;
    lastTop.current = viewport?.clientHeight ? viewport.scrollTop : null;
  }, []);

  const pauseFollowing = useCallback(() => {
    following.current = false;
    const viewport = viewportRef.current;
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
        event.shiftKey ||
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
    viewport.addEventListener("keydown", onKeyDown);
    viewport.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      viewport.removeEventListener("keydown", onKeyDown);
      viewport.removeEventListener("wheel", onWheel);
    };
  }, [resumeFollowing]);

  const followBottom = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport?.clientHeight) {
      // Hidden panes have no usable scroll position; keep the last follow decision.
      lastTop.current = null;
      onAwayChange?.(false);
      return;
    }
    const top = viewport.scrollTop;
    const bottom = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (!following.current) {
      onAwayChange?.(bottom - top > 1);
      // A restored pane establishes a baseline, not a new follow decision.
      lastTop.current ??= top;
      return;
    }
    // Scrollbar and touch movement can be visible before the scroll event is dispatched.
    if (lastTop.current !== null && movedUpWithoutClamp(top, lastTop.current, bottom)) {
      lastTop.current = top;
      following.current = false;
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
    // Keep the synchronous path for new turns and streaming, even without ResizeObserver.
    followBottom();
    const observer = observerRef.current;
    if (!observer || contentRef.current || !viewportRef.current) return;
    // Side chat has no content wrapper and retains only a bounded number of turn rows.
    const rows = Array.from(viewportRef.current.children);
    for (const row of rows) observer.observe(row);
    return () => {
      for (const row of rows) observer.unobserve(row);
    };
  }, [revision, followBottom]);

  function onScroll({ currentTarget: viewport }: UIEvent<HTMLDivElement>) {
    if (!viewport.clientHeight) {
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
    } else if (top > previousTop && bottom - top <= threshold) {
      // The threshold only applies on the way back to the tail.
      following.current = true;
    }
  }

  return { viewportRef, contentRef, onScroll, resumeFollowing, pauseFollowing };
}
