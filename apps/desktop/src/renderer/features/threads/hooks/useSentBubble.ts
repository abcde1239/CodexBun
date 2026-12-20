import { useLayoutEffect, useRef } from "react";

// Only a local send arms the next bubble, never a restored or streamed turn.
export function useSentBubble<T extends HTMLElement = HTMLElement>(
  latestId: string | number | undefined,
) {
  const lastTurn = useRef<T>(null);
  const submitted = useRef<string | number | undefined>(undefined);
  useLayoutEffect(() => {
    if (latestId === undefined || submitted.current !== latestId) return;
    submitted.current = undefined;
    const turn = lastTurn.current;
    if (!turn || turn.ownerDocument.documentElement.dataset.motion !== "on") return;
    const view = turn.ownerDocument.defaultView;
    if (!view?.matchMedia?.("(prefers-reduced-motion: no-preference)").matches) return;
    const bubble = turn.querySelector(":scope > .chat-user-message, :scope > .chat-user-prompt");
    bubble?.animate?.(
      [
        { transform: "translateY(26px) scale(0.97)", opacity: 0.45 },
        { transform: "translateY(0) scale(1)", opacity: 1 },
      ],
      { duration: 140, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
    );
  }, [latestId]);
  return { lastTurn, submitted };
}
