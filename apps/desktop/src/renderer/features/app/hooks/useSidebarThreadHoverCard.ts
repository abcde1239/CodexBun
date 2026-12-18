import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
  type RefObject,
} from "react";
const dwellMs = 350;
function contains(element: Element | null, target: EventTarget | null) {
  return target instanceof Node && Boolean(element?.contains(target));
}

export function useSidebarHoverCard<T extends HTMLElement>(
  anchor: RefObject<T | null>,
  path: string | undefined,
  threadId: string | undefined,
  menuClosed: boolean,
  focusSelector = ":scope > button",
) {
  const enabled = path !== undefined && menuClosed;
  const card = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"pending" | "visible" | null>(null);
  const dismiss = useCallback(() => setPhase(null), []);

  useLayoutEffect(() => dismiss(), [dismiss, path, threadId, enabled]);

  useEffect(() => {
    const row = anchor.current;
    if (!enabled || !phase || !row) return;
    const dwell =
      phase === "pending"
        ? window.setTimeout(() => {
            setPhase((current) => (current === "pending" ? "visible" : current));
          }, dwellMs)
        : undefined;

    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (contains(card.current, document.activeElement)) {
        row?.querySelector<HTMLElement>(focusSelector)?.focus({ preventScroll: true });
      }
      dismiss();
    }
    function outsideCard(event: Event) {
      if (!contains(card.current, event.target)) dismiss();
    }

    // In-app navigation can change selection or hide a branch without changing the URL.
    const navigation = new MutationObserver(dismiss);
    navigation.observe(row.closest(".sidebar") ?? row.closest("ul") ?? row, {
      attributes: true,
      subtree: true,
      attributeFilter: ["aria-current", "hidden"],
    });
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outsideCard, true);
    document.addEventListener("click", outsideCard, true);
    document.addEventListener("contextmenu", dismiss, true);
    window.addEventListener("scroll", outsideCard, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("popstate", dismiss);
    window.addEventListener("hashchange", dismiss);
    return () => {
      window.clearTimeout(dwell);
      navigation.disconnect();
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outsideCard, true);
      document.removeEventListener("click", outsideCard, true);
      document.removeEventListener("contextmenu", dismiss, true);
      window.removeEventListener("scroll", outsideCard, true);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("popstate", dismiss);
      window.removeEventListener("hashchange", dismiss);
    };
  }, [anchor, dismiss, enabled, focusSelector, phase]);

  return {
    card,
    visible: enabled && phase === "visible",
    dismiss,
    rowEvents: {
      onPointerEnter(this: void, event: PointerEvent<T>) {
        if (enabled && event.pointerType !== "touch") {
          setPhase((current) => current ?? "pending");
        }
      },
      onPointerLeave(event: PointerEvent<T>) {
        if (
          !contains(card.current, event.relatedTarget) &&
          !contains(card.current, document.activeElement)
        )
          dismiss();
      },
      onPointerCancel: dismiss,
      onFocus(event: FocusEvent<T>) {
        if (
          enabled &&
          event.target.matches(":focus-visible") &&
          Array.from(event.currentTarget.querySelectorAll(focusSelector)).includes(event.target)
        ) {
          setPhase("visible");
        }
      },
      onBlur(event: FocusEvent<T>) {
        if (
          !contains(event.currentTarget, event.relatedTarget) &&
          !contains(card.current, event.relatedTarget)
        )
          dismiss();
      },
      onClickCapture: dismiss,
    },
    onCardLeave(this: void, event: PointerEvent<HTMLDivElement>) {
      if (
        !contains(anchor.current, event.relatedTarget) &&
        !contains(card.current, document.activeElement)
      )
        dismiss();
    },
    onCardBlur(this: void, event: FocusEvent<HTMLDivElement>) {
      if (
        !contains(anchor.current, event.relatedTarget) &&
        !contains(card.current, event.relatedTarget)
      )
        dismiss();
    },
  };
}

export const useSidebarThreadHoverCard = useSidebarHoverCard<HTMLLIElement>;
